import { execFile, spawn, spawnSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { text } from "node:stream/consumers";
import type { InlineConfig, Plugin, ViteDevServer } from "vite";
import { EXPOSURE, accepts, answerAppDir, appDirAt, lanAddresses } from "vibestack/vite";
import type { CliContext, CommandResult } from "../runner.ts";
import { findBin, readJsonRecord } from "../workspace.ts";

type NonEmpty<T> = readonly [T, ...T[]];

interface DeviceFlags {
  readonly app: string | undefined;
  readonly port: string | undefined;
  readonly host: string | undefined;
  readonly ios: boolean;
  readonly android: boolean;
  readonly target: string | undefined;
  readonly https: boolean;
}

interface UsbForward {
  readonly command: string;
  readonly url: string;
}

interface Forwarded {
  readonly serial: string;
  readonly ports: NonEmpty<number>;
  readonly url: string;
}

type Platform = "ios" | "android";

interface Opened {
  readonly platform: Platform;
  readonly device: string;
  readonly name: string;
  readonly booted: boolean;
  readonly url: string;
}

interface DeviceServer {
  readonly app: string;
  readonly reused: boolean;
  readonly port: number;
  readonly urls: NonEmpty<string>;
  readonly bonjour?: string;
  readonly warning?: string;
  readonly forwarded?: NonEmpty<Forwarded>;
  readonly usb?: UsbForward;
  readonly opened?: NonEmpty<Opened>;
}

interface Simulator {
  readonly udid: string;
  readonly name: string;
  readonly booted: boolean;
}

interface AndroidSdk {
  readonly adb: string;
  readonly emulator: string;
}

type AndroidChoice =
  | { readonly kind: "attached"; readonly serial: string; readonly name: string }
  | { readonly kind: "avd"; readonly name: string };

type Choice =
  | { readonly platform: "ios"; readonly simulator: Simulator }
  | { readonly platform: "android"; readonly sdk: AndroidSdk; readonly device: AndroidChoice };

type Booted =
  | { readonly platform: "ios"; readonly device: string; readonly name: string; readonly booted: boolean }
  | { readonly platform: "android"; readonly sdk: AndroidSdk; readonly device: string; readonly name: string; readonly booted: boolean };

interface Forwarding {
  readonly sdk: AndroidSdk;
  readonly ports: NonEmpty<number>;
  readonly present: ReadonlySet<string>;
}

interface Certificate {
  readonly key: Buffer;
  readonly cert: Buffer;
}

interface Shown {
  readonly qr: string;
  readonly again: string;
  readonly hints: boolean;
  readonly watched: string | undefined;
}

interface Owned {
  readonly stop: () => Promise<void>;
  readonly track: (complain: (msg: string) => void) => void;
  readonly watched: string | undefined;
}

interface Ran {
  readonly ok: boolean;
  readonly out: string;
  readonly err: string;
}

class Refusal extends Error {
  readonly exitCode: 1 | 2;
  constructor(message: string, exitCode: 1 | 2) {
    super(message);
    this.exitCode = exitCode;
  }
}

type PortState = "ours" | "exposed" | "taken" | "free";

type Picked =
  | { readonly kind: "chosen"; readonly port: number; readonly reused: boolean }
  | { readonly kind: "none"; readonly states: readonly PortState[] };

const PORTS_TRIED = 20;
const LAST_PORT = 65_535;
const PROBE_MS = 2000;
const BUILD_OUTPUT_BYTES = 16 * 1024 * 1024;
const CLEANUP_MS = 10_000;
const STEP_MS = 60_000;
const BOOT_MS = 300_000;
const CERTIFICATE_DAYS = 30;
const CONSOLE_PORTS = { first: 5554, last: 5584 };
const ANDROID_BOOTED = 'while [ "$(getprop sys.boot_completed)" != 1 ]; do sleep 1; done';
const IOS_BROWSER = "com.apple.mobilesafari";
const PLATFORMS: readonly Platform[] = ["ios", "android"];
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
const EVERY_ADDRESS = "0.0.0.0";
const PLATFORM_NAMES: Readonly<Record<Platform, string>> = { ios: "iOS Simulator", android: "Android emulator" };
const LOCAL_NAMES: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "[::1]"]);

function answersLoopback(host: string): boolean {
  return host.startsWith("127.") || host === "0.0.0.0";
}

function loopbackOnly(host: string): string {
  return `--ios and --android open the app at localhost, which a server on --host ${host} does not answer: pass --host 127.0.0.1, or no --host.`;
}

function executable(binary: string): string {
  return process.platform === "win32" ? `${binary}.exe` : binary;
}

function onPath(binary: string): boolean {
  return (process.env.PATH ?? "").split(path.delimiter).some((dir) => dir !== "" && fs.existsSync(path.join(dir, executable(binary))));
}

function androidSdk(): AndroidSdk {
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || path.join(os.homedir(), process.platform === "darwin" ? "Library/Android/sdk" : "Android/Sdk");
  const tool = (dir: string, binary: string) => {
    const inSdk = path.join(sdk, dir, executable(binary));
    return fs.existsSync(inSdk) ? inSdk : binary;
  };
  return { adb: tool("platform-tools", "adb"), emulator: tool("emulator", "emulator") };
}

function execute(file: string, args: readonly string[], options: { readonly cwd?: string; readonly maxBuffer?: number; readonly timeout?: number; readonly signal?: AbortSignal } = {}): Promise<Ran> {
  return new Promise((resolve) => {
    execFile(file, args, { encoding: "utf8", ...options, timeout: options.timeout ?? STEP_MS }, (error, out, err) => {
      resolve({ ok: error === null, out, err: err.trim() || (error?.message ?? "") });
    });
  });
}

async function must(file: string, args: readonly string[], timeout?: number): Promise<string> {
  const ran = await execute(file, args, timeout === undefined ? {} : { timeout });
  if (!ran.ok) throw new Refusal(`${[path.basename(file), ...args].join(" ")} failed: ${ran.err}`, 1);
  return ran.out;
}

function lines(content: string): string[] {
  return content.split("\n").map((line) => line.trim()).filter((line) => line !== "");
}

function serialsIn(listing: string, states: readonly string[]): string[] {
  return lines(listing).map((line) => line.split(/\s+/)).filter(([, state = ""]) => states.includes(state)).map(([serial = ""]) => serial);
}

function reverseArgs(serial: string, port: number): string[] {
  return ["-s", serial, "reverse", `tcp:${String(port)}`, `tcp:${String(port)}`];
}

async function forwardAttached(sdk: AndroidSdk, ports: NonEmpty<number>, serials: readonly string[], already: ReadonlySet<string>, complain: (msg: string) => void): Promise<Set<string>> {
  const forwarded = new Set<string>();
  for (const serial of serials) {
    const failed = already.has(serial) ? undefined : (await Promise.all(ports.map((port) => execute(sdk.adb, reverseArgs(serial, port))))).find((ran) => !ran.ok);
    if (failed === undefined) forwarded.add(serial);
    else complain(`adb could not forward ${serial}: ${failed.err}\n`);
  }
  return forwarded;
}

function trackedListings(): (chunk: string) => string[] {
  let pending = "";
  return (chunk) => {
    pending += chunk;
    const whole: string[] = [];
    for (let end = 4 + Number.parseInt(pending.slice(0, 4), 16); pending.length >= end; end = 4 + Number.parseInt(pending.slice(0, 4), 16)) {
      whole.push(pending.slice(4, end));
      pending = pending.slice(end);
    }
    return whole;
  };
}

function proxyPorts(proxy: ViteDevServer["config"]["server"]["proxy"]): number[] {
  return Object.values(proxy ?? {}).flatMap((entry) => {
    const target = typeof entry === "string" ? entry : entry.target;
    const url = typeof target === "string" ? URL.parse(target) : null;
    return url !== null && LOCAL_NAMES.has(url.hostname) && url.port !== "" ? [Number(url.port)] : [];
  });
}

function simulators(listed: unknown): readonly Simulator[] {
  const devices = typeof listed === "object" && listed !== null && "devices" in listed && typeof listed.devices === "object" && listed.devices !== null ? listed.devices : {};
  return Object.entries(devices)
    .flatMap(([runtime, entries]: [string, unknown]) => {
      const version = /SimRuntime\.iOS-(\d+)-(\d+)$/.exec(runtime);
      if (version === null || !Array.isArray(entries)) return [];
      return entries.flatMap((entry: unknown) => {
        const { udid, name, state } = typeof entry === "object" && entry !== null ? entry as Record<string, unknown> : {};
        return typeof udid === "string" && typeof name === "string" ? [{ udid, name, booted: state === "Booted", ios: Number(version[1]) * 1000 + Number(version[2]) }] : [];
      });
    })
    .sort((a, b) => b.ios - a.ios)
    .map(({ udid, name, booted }) => ({ udid, name, booted }));
}

function chooseSimulator(available: readonly Simulator[], current: string | undefined, target: string | undefined): Simulator {
  const named = (list: readonly Simulator[]) => list.map((simulator) => `${simulator.name} (${simulator.udid})`).join(", ");
  if (target !== undefined) {
    const matches = available.filter((simulator) => simulator.udid === target || simulator.name === target);
    const found = matches.find((simulator) => simulator.booted) ?? matches[0];
    if (found === undefined) throw new Refusal(`No available simulator is named "${target}"; there are ${named(available) || "none"}.`, 2);
    return found;
  }
  const booted = available.filter((simulator) => simulator.booted);
  if (booted.length > 1) throw new Refusal(`${String(booted.length)} simulators are booted: pass --target with one of ${named(booted)}.`, 2);
  const found = booted[0] ?? available.find((simulator) => simulator.udid === current) ?? available.find((simulator) => simulator.name.startsWith("iPhone"));
  if (found === undefined) throw new Refusal("--ios found no iPhone simulator: add one in Xcode, under Window > Devices and Simulators.", 1);
  return found;
}

async function chooseIos(target: string | undefined): Promise<Choice> {
  const listed = await execute("xcrun", ["simctl", "list", "devices", "available", "--json"]);
  if (!listed.ok) throw new Refusal(`--ios needs Xcode's Simulator: ${listed.err}`, 1);
  const current = target === undefined ? (await execute("defaults", ["read", "com.apple.iphonesimulator", "CurrentDeviceUDID"])).out.trim() : "";
  return { platform: "ios", simulator: chooseSimulator(simulators(JSON.parse(listed.out)), current || undefined, target) };
}

async function chooseAndroid(target: string | undefined): Promise<Choice> {
  const sdk = androidSdk();
  const listed = await execute(sdk.adb, ["devices"]);
  if (!listed.ok) throw new Refusal(`--android needs the Android SDK's adb: install Android Studio, or set ANDROID_HOME. ${listed.err}`, 1);
  const serials = serialsIn(listed.out, ["device", "offline"]);
  const attached = await Promise.all(serials.map(async (serial) => {
    if (!serial.startsWith("emulator-")) return { serial, name: serial, err: "" };
    const named = await execute(sdk.adb, ["-s", serial, "emu", "avd", "name"]);
    return { serial, name: named.ok ? lines(named.out)[0] : undefined, err: named.err };
  }));
  const avds = lines((await execute(sdk.emulator, ["-list-avds"])).out).filter((line) => /^[\w.-]+$/.test(line));
  const choose = (device: AndroidChoice): Choice => ({ platform: "android", sdk, device });
  const running = attached.find((device) => device.serial === target || device.name === target);
  if (running !== undefined) return choose({ kind: "attached", serial: running.serial, name: running.name ?? running.serial });
  const unnamed = attached.find((device) => device.name === undefined);
  if (target !== undefined && avds.includes(target) && unnamed !== undefined) {
    throw new Refusal(`${unnamed.serial} did not say which AVD it runs, so ${target} may be running there already: pass --target ${unnamed.serial} to open it. ${unnamed.err}`.trim(), 1);
  }
  if (target !== undefined && avds.includes(target)) return choose({ kind: "avd", name: target });
  const listing = `attached: ${attached.map((device) => device.serial).join(", ") || "none"}; AVDs: ${avds.join(", ") || "none"}`;
  if (target !== undefined) throw new Refusal(`No attached device or AVD is "${target}" (${listing}).`, 2);
  const [only, ...more] = attached;
  if (only !== undefined && more.length === 0) return choose({ kind: "attached", serial: only.serial, name: only.name ?? only.serial });
  const [avd, ...moreAvds] = avds;
  if (only === undefined && avd !== undefined && moreAvds.length === 0) return choose({ kind: "avd", name: avd });
  if (only === undefined && avd === undefined) throw new Refusal("--android found no device: create an AVD in Android Studio's Device Manager, or attach a phone with USB debugging on.", 1);
  throw new Refusal(`Pass --target with the device to open (${listing}).`, 2);
}

async function freeConsolePort(): Promise<number> {
  for (let port = CONSOLE_PORTS.first; port <= CONSOLE_PORTS.last; port += 2) {
    if (!(await accepts("127.0.0.1", port)) && !(await accepts("127.0.0.1", port + 1))) return port;
  }
  throw new Refusal(`Every emulator console port from ${String(CONSOLE_PORTS.first)} to ${String(CONSOLE_PORTS.last)} is in use.`, 1);
}

async function bootAvd(sdk: AndroidSdk, name: string): Promise<string> {
  const port = await freeConsolePort();
  const serial = `emulator-${String(port)}`;
  const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "vibestack-emulator-")), `${name}.log`);
  const output = fs.openSync(log, "wx");
  const emulator = spawn(sdk.emulator, ["-avd", name, "-port", String(port)], { detached: true, stdio: ["ignore", output, output] });
  fs.closeSync(output);
  emulator.unref();
  let stop = () => undefined;
  const stopped = new Promise<"stopped">((resolve) => { stop = () => { resolve("stopped"); }; });
  emulator.once("exit", stop);
  const waiting = new AbortController();
  const booted = await Promise.race([execute(sdk.adb, ["-s", serial, "wait-for-device", "shell", ANDROID_BOOTED], { timeout: BOOT_MS, signal: waiting.signal }), stopped]);
  emulator.off("exit", stop);
  if (booted === "stopped") {
    waiting.abort();
    throw new Refusal(`The emulator stopped before ${name} booted; its output is in ${log}.`, 1);
  }
  if (!booted.ok) throw new Refusal(`${name} did not boot within ${String(BOOT_MS / 1000)} s: ${booted.err}`, 1);
  return serial;
}

function unlockByLaunching(udid: string, app: string): Promise<string> {
  return must("xcrun", ["simctl", "launch", udid, app]);
}

async function boot(choice: Choice): Promise<Booted> {
  if (choice.platform === "ios") {
    const { udid, name, booted } = choice.simulator;
    await must("xcrun", ["simctl", "bootstatus", udid, "-b"], BOOT_MS);
    await must("open", ["-a", "Simulator", "--args", "-CurrentDeviceUDID", udid]);
    return { platform: "ios", device: udid, name, booted: !booted };
  }
  const { sdk, device } = choice;
  if (device.kind === "avd") return { platform: "android", sdk, device: await bootAvd(sdk, device.name), name: device.name, booted: true };
  await must(sdk.adb, ["-s", device.serial, "wait-for-device", "shell", ANDROID_BOOTED], BOOT_MS);
  return { platform: "android", sdk, device: device.serial, name: device.name, booted: false };
}

async function show(booted: Booted, ports: NonEmpty<number>, url: string): Promise<Opened> {
  if (booted.platform === "ios") {
    await unlockByLaunching(booted.device, IOS_BROWSER);
    await must("xcrun", ["simctl", "openurl", booted.device, url]);
  } else {
    for (const port of ports) await must(booted.sdk.adb, reverseArgs(booted.device, port));
    const started = await must(booted.sdk.adb, ["-s", booted.device, "shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", url]);
    if (started.includes("Error")) throw new Refusal(`${booted.device} could not open ${url}: ${started.trim()}`, 1);
  }
  return { platform: booted.platform, device: booted.device, name: booted.name, booted: booted.booted, url };
}

async function portState(baseUrl: string, host: string, port: number, root: string): Promise<PortState> {
  if (!(await accepts(host, port))) return (await accepts("localhost", port)) ? "taken" : "free";
  if ((await appDirAt(baseUrl)) !== root) return "taken";
  if (!host.startsWith("127.")) return "ours";
  return (await Promise.all(lanAddresses().map((address) => accepts(address, port)))).some(Boolean) ? "exposed" : "ours";
}

function choosePort(candidates: readonly number[], state: (port: number) => Promise<PortState>): Promise<Picked> {
  return new Promise((resolve) => {
    const states = candidates.map(async (at) => {
      const found = await state(at);
      if (found === "ours") resolve({ kind: "chosen", port: at, reused: true });
      return found;
    });
    void Promise.all(states).then((settled) => {
      const free = candidates[settled.indexOf("free")];
      resolve(free === undefined ? { kind: "none", states: settled } : { kind: "chosen", port: free, reused: false });
    });
  });
}

async function bonjourName(): Promise<string | undefined> {
  const named = process.platform === "darwin" ? (await execute("scutil", ["--get", "LocalHostName"], { timeout: PROBE_MS })).out.trim() : "";
  return named === "" ? undefined : `${named}.local`;
}

async function certificate(rootDir: string, names: readonly string[]): Promise<Certificate> {
  const dir = path.join(rootDir, ".cache", "device-tls");
  const keyFile = path.join(dir, "key.pem");
  const certFile = path.join(dir, "cert.pem");
  const read = (): Certificate => ({ key: fs.readFileSync(keyFile), cert: fs.readFileSync(certFile) });
  const covers = (made: X509Certificate) => made.validToDate > new Date() && names.every((name) => (net.isIPv4(name) ? made.checkIP(name) : made.checkHost(name)) !== undefined);
  if (fs.existsSync(keyFile) && fs.existsSync(certFile) && covers(new X509Certificate(fs.readFileSync(certFile)))) return read();
  fs.mkdirSync(dir, { recursive: true });
  const alternatives = names.map((name) => `${net.isIPv4(name) ? "IP" : "DNS"}:${name}`).join(",");
  const made = await execute("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", String(CERTIFICATE_DAYS), "-subj", "/CN=vibestack device", "-addext", `subjectAltName=${alternatives}`, "-keyout", keyFile, "-out", certFile]);
  if (!made.ok) throw new Refusal(`--https needs openssl to make this computer's certificate: ${made.err}`, 1);
  return read();
}

async function buildDependencies(rootDir: string, name: string): Promise<string | undefined> {
  const turbo = createRequire(path.join(rootDir, "package.json")).resolve("turbo/bin/turbo");
  const tasks = readJsonRecord(path.join(rootDir, "turbo.json"))?.tasks;
  const generated = typeof tasks === "object" && tasks !== null && "//#gen" in tasks ? ["//#gen"] : [];
  const built = await execute(process.execPath, [turbo, "run", ...generated, "build", `--filter=${name}^...`, "--output-logs=errors-only"], { cwd: rootDir, timeout: 0, maxBuffer: BUILD_OUTPUT_BYTES });
  return built.ok ? undefined : `${built.out}${built.err}`.trim();
}

function regenerateOnSave(rootDir: string, dir: string, complain: (msg: string) => void): { readonly dir: string; readonly plugin: Plugin; readonly stop: () => void } | undefined {
  const specs = path.join(rootDir, dir);
  const spec = findBin(rootDir, "spec");
  if (spec === undefined || !fs.existsSync(specs)) return undefined;
  let running: ReturnType<typeof spawn> | undefined;
  let queued = false;
  const generate = () => {
    if (running !== undefined) {
      queued = true;
      return;
    }
    const generating = spawn(spec, ["gen", "--if-valid"], { cwd: rootDir, stdio: ["ignore", "ignore", "pipe"] });
    running = generating;
    const said = text(generating.stderr);
    generating.once("error", (error) => { complain(`spec gen did not start: ${error.message}\n`); });
    generating.once("close", (code) => {
      running = undefined;
      if (code !== null && code > 0) void said.then((err) => { complain(`spec gen: ${err.trim()}\n`); });
      if (!queued) return;
      queued = false;
      generate();
    });
  };
  const saved = (_event: string, file: string) => {
    const relative = path.relative(specs, file);
    if (!relative.startsWith("..") && !path.isAbsolute(relative) && relative !== "lock.json" && !relative.endsWith(".tmp")) generate();
  };
  return {
    dir,
    plugin: {
      name: "vibestack-device-spec-gen",
      configureServer(server) {
        server.watcher.add(specs).on("all", saved);
      },
    },
    stop: () => {
      queued = false;
      running?.kill();
    },
  };
}

function unforward(sdk: AndroidSdk, ports: NonEmpty<number>, serials: Iterable<string>): void {
  for (const serial of serials) {
    for (const port of ports) spawnSync(sdk.adb, ["-s", serial, "reverse", "--remove", `tcp:${String(port)}`], { stdio: "ignore", timeout: CLEANUP_MS });
  }
}

function keepForwarding({ sdk, ports, present }: Forwarding, complain: (msg: string) => void): () => Promise<void> {
  let forwards = Promise.resolve(present);
  let stopped = false;
  let why = "";
  const listings = trackedListings();
  const tracker = spawn(sdk.adb, ["track-devices"], { stdio: ["ignore", "pipe", "ignore"] });
  tracker.once("error", (error) => { why = `: ${error.message}`; });
  tracker.once("close", () => {
    if (!stopped) complain(`adb track-devices stopped, so a phone attached from now on is not forwarded${why || "."}\n`);
  });
  tracker.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    for (const listing of listings(chunk)) {
      forwards = forwards.then((already) => (stopped ? already : forwardAttached(sdk, ports, serialsIn(listing, ["device"]), already, complain)));
    }
  });
  return () => {
    stopped = true;
    tracker.kill();
    return forwards.then((last) => { unforward(sdk, ports, last); });
  };
}

async function own(ctx: CliContext, inline: InlineConfig, specDir: string, forwarding: Forwarding): Promise<Owned> {
  const generating = regenerateOnSave(ctx.rootDir, specDir, ctx.io.writeErr);
  const { createServer } = await import("vite");
  const server = await createServer({ ...inline, plugins: [...(inline.plugins ?? []), ...(generating === undefined ? [] : [generating.plugin])] });
  let forget: () => Promise<void> | void = () => { unforward(forwarding.sdk, forwarding.ports, forwarding.present); };
  const stop = async () => {
    for (const signal of SIGNALS) process.off(signal, stopAndExit);
    generating?.stop();
    await forget();
    await server.close();
  };
  const stopAndExit = () => { void stop().finally(() => { process.exit(0); }); };
  try {
    await server.listen();
  } catch (error) {
    await stop();
    throw error;
  }
  for (const signal of SIGNALS) process.once(signal, stopAndExit);
  return {
    stop,
    track: (complain) => { forget = keepForwarding(forwarding, complain); },
    watched: generating?.dir,
  };
}

function formatDevice(server: DeviceServer, shown: Shown): readonly string[] {
  const hinted = shown.hints ? PLATFORMS.filter((platform) => (platform !== "ios" || process.platform === "darwin") && !server.opened?.some((opened) => opened.platform === platform)) : [];
  return [
    shown.qr,
    "",
    ...server.urls,
    ...(server.bonjour === undefined ? [] : [`By this computer's name: ${server.bonjour}`]),
    server.warning === undefined ? "Only this computer, its simulators and emulators, and a phone adb forwards to can open it." : "Open it on a phone on this Wi-Fi.",
    ...(server.warning === undefined ? [] : [server.warning]),
    ...(server.forwarded ?? []).map((forwarded) => `adb forwards ${forwarded.serial}: open ${forwarded.url} on it`),
    ...(server.usb ? [`Android over USB: ${server.usb.command}, then ${server.usb.url}`] : []),
    ...(server.opened ?? []).map((opened) => `Opened in ${opened.name}${opened.booted ? ", which this run booted" : ""}: ${opened.url}`),
    ...hinted.map((platform) => `${PLATFORM_NAMES[platform]}: pnpm cli device --${platform} ${shown.again}`),
    ...(shown.watched === undefined ? [] : [`Saving a spec under ${shown.watched}/ regenerates its code.`]),
    server.reused ? `Already serving on port ${String(server.port)}.` : "Serving until Ctrl+C.",
  ];
}

async function serve(flags: DeviceFlags, ctx: CliContext): Promise<CommandResult> {
  const app = flags.app ?? "apps/app";
  const appDir = path.resolve(ctx.rootDir, app);
  const port = flags.port === undefined ? undefined : Number(flags.port);
  if (port !== undefined && !(Number.isInteger(port) && port > 0 && port < 65536)) {
    return { ok: false, message: `--port takes a port number, not "${String(flags.port)}".`, exitCode: 2 };
  }
  if (flags.host !== undefined && !net.isIPv4(flags.host)) {
    return { ok: false, message: `--host takes an IPv4 address, not "${flags.host}".`, exitCode: 2 };
  }
  const name = readJsonRecord(path.join(appDir, "package.json"))?.name;
  if (typeof name !== "string") {
    return { ok: false, message: `No app package at ${app}.`, exitCode: 2 };
  }
  const platforms = PLATFORMS.filter((platform) => flags[platform]);
  if (flags.target !== undefined && platforms.length !== 1) {
    return { ok: false, message: "--target names one device: pass it with --ios or with --android.", exitCode: 2 };
  }
  if (platforms.length > 0 && flags.host !== undefined && !answersLoopback(flags.host)) {
    return { ok: false, message: loopbackOnly(flags.host), exitCode: 2 };
  }
  if (platforms.length > 0 && flags.https) {
    return { ok: false, message: "--ios and --android open localhost, which a browser already treats as secure: drop --https.", exitCode: 2 };
  }
  const specDir = (await import("vibestack/config")).loadConfig(ctx.rootDir).spec.dir;
  const { renderUnicodeCompact } = await import("uqr");
  const choices: Choice[] = [];
  for (const platform of platforms) choices.push(platform === "ios" ? await chooseIos(flags.target) : await chooseAndroid(flags.target));
  const devices: Booted[] = [];
  for (const choice of choices) devices.push(await boot(choice));
  const everywhere = flags.host === undefined || flags.host === EVERY_ADDRESS;
  const hosts = everywhere ? lanAddresses() : [flags.host];
  const [firstHost = "127.0.0.1", ...otherHosts] = hosts;
  const exposed = !firstHost.startsWith("127.");

  const root = fs.realpathSync(appDir);
  const logLevel = ctx.json ? "warn" : "info";
  const config = await (await import("vite")).resolveConfig({ root, logLevel }, "serve");
  const answering = answerAppDir();
  const protocol = flags.https || config.server.https ? "https" : "http";
  const url = (host: string, at: number) => `${protocol}://${host}:${String(at)}${config.base}`;
  const lastTried = Math.min(config.server.port + PORTS_TRIED - 1, LAST_PORT);
  const candidates = port === undefined ? Array.from({ length: lastTried - config.server.port + 1 }, (_, offset) => config.server.port + offset) : [port];
  const chosen = await choosePort(candidates, (at) => portState(url(firstHost, at), firstHost, at, root));
  if (chosen.kind === "none") {
    if (port !== undefined && chosen.states[0] === "exposed") {
      return { ok: false, message: `The server on port ${String(port)} serves this app on every network address, which --host ${firstHost} keeps it off: stop it, or pass a free --port.`, exitCode: 1 };
    }
    const tried = port === undefined ? `ports ${String(config.server.port)} to ${String(lastTried)} are` : `port ${String(port)} is`;
    return { ok: false, message: `${tried} in use by another server: pass a free --port.`, exitCode: 1 };
  }
  const loopback = chosen.reused ? await accepts("127.0.0.1", chosen.port) : flags.host === undefined || answersLoopback(flags.host);
  if (devices.length > 0 && !loopback) {
    return { ok: false, message: `The server already on port ${String(chosen.port)} answers only ${firstHost}, not the localhost that --ios and --android open: stop it, or pass --host 127.0.0.1 to start another.`, exitCode: 2 };
  }
  const local = url("localhost", chosen.port);
  const ports: NonEmpty<number> = [chosen.port, ...proxyPorts(config.server.proxy).filter((proxied) => proxied !== chosen.port)];
  const sdk = androidSdk();
  const usb = loopback && (path.isAbsolute(sdk.adb) || onPath(sdk.adb));
  const made = new Set(devices.flatMap((device) => (device.platform === "android" ? [device.device] : [])));
  const bonjour = everywhere && exposed ? await bonjourName() : undefined;

  let owned: Owned | undefined;
  if (!chosen.reused) {
    const secured = flags.https ? await certificate(ctx.rootDir, [...new Set(["localhost", "127.0.0.1", ...hosts, ...(bonjour === undefined ? [] : [bonjour])])]) : undefined;
    if (!ctx.json) ctx.io.writeErr(`Building what ${app} uses...\n`);
    const failed = await buildDependencies(ctx.rootDir, name);
    if (failed !== undefined) return { ok: false, message: `Building what ${app} uses failed:\n${failed}`, exitCode: 1 };
    owned = await own(ctx, {
      root,
      clearScreen: false,
      logLevel,
      plugins: config.plugins.some((plugin) => plugin.name === answering.name) ? [] : [answering],
      server: { host: flags.host ?? (hosts.length === 0 ? "127.0.0.1" : true), port: chosen.port, strictPort: true, ...(secured === undefined ? {} : { https: secured }) },
    }, specDir, { sdk, ports, present: made });
  }
  try {
    const opened: Opened[] = [];
    for (const device of devices) opened.push(await show(device, ports, local));
    const found = usb ? await forwardAttached(sdk, ports, serialsIn((await execute(sdk.adb, ["devices"])).out, ["device"]), made, ctx.io.writeErr) : new Set<string>();
    for (const serial of found) made.add(serial);
    if (usb) owned?.track(ctx.io.writeErr);
    const [first, ...moreOpened] = opened;
    const [forwarded, ...moreForwarded] = [...made].map((serial): Forwarded => ({ serial, ports, url: local }));
    const data: DeviceServer = {
      app,
      reused: chosen.reused,
      port: chosen.port,
      urls: [url(firstHost, chosen.port), ...otherHosts.map((host) => url(host, chosen.port))],
      ...(bonjour === undefined ? {} : { bonjour: url(bonjour, chosen.port) }),
      ...(exposed ? { warning: EXPOSURE } : {}),
      ...(first === undefined ? {} : { opened: [first, ...moreOpened] }),
      ...(forwarded === undefined ? {} : { forwarded: [forwarded, ...moreForwarded] }),
      ...(usb && forwarded === undefined ? { usb: { command: `${sdk.adb} reverse tcp:${String(chosen.port)} tcp:${String(chosen.port)}`, url: local } } : {}),
    };
    const again = [...(flags.app === undefined ? [] : [`--app ${flags.app}`]), `--port ${String(chosen.port)}`, ...(flags.host === undefined ? [] : [`--host ${flags.host}`])].join(" ");
    return { ok: true, data, lines: formatDevice(data, { qr: renderUnicodeCompact(data.urls[0]), again, hints: loopback && !flags.https, watched: owned?.watched }) };
  } catch (error) {
    await owned?.stop();
    throw error;
  }
}

export function runDevice({ flags }: { readonly flags: DeviceFlags; readonly positionals: readonly string[] }, ctx: CliContext): Promise<CommandResult> {
  return serve(flags, ctx).catch((error: unknown) => {
    if (error instanceof Refusal) return { ok: false, message: error.message, exitCode: error.exitCode };
    throw error;
  });
}
