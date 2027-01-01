import { execFileSync, spawn, spawnSync, type ChildProcessByStdio } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type { Readable } from "node:stream";
import { text as readText } from "node:stream/consumers";
import { parseEnv } from "node:util";
import vm from "node:vm";
import { chromium } from "playwright";
import { buildTokenProject } from "vibestack/design/project";
import { describe, expect, test, vi } from "vitest";
import { commands, defineCommand, runCli, type CliIo } from "../src/index.ts";
import { runDoctorCloudWithOptions } from "../src/commands/doctor-cloud.ts";
import { auditProductionEnvConfig } from "../src/commands/predeploy-check.ts";
import { patchProcessWorkerSource, VIVARI_UPSTREAM_REVISION } from "../src/commands/prepare-vivari.ts";
import {
  runSetupStripeWithOptions,
  STRIPE_DASHBOARD_API_KEYS_URL,
  updateEnvFileKeys,
  VIBECEL_STRIPE_CATALOG,
} from "../src/commands/setup-stripe.ts";

const templateRoot = path.resolve(import.meta.dirname, "../../..");
const mainPath = path.resolve(import.meta.dirname, "../src/main.ts");

function createRecorder(): { readonly io: CliIo; readonly out: () => string; readonly err: () => string } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    io: {
      writeOut: (text) => {
        stdout.push(text);
      },
      writeErr: (text) => {
        stderr.push(text);
      },
    },
    out: () => stdout.join(""),
    err: () => stderr.join(""),
  };
}

function parseJson(raw: string): unknown {
  return JSON.parse(raw) as unknown;
}

async function freePort(): Promise<number> {
  const server = http.createServer();
  await new Promise<void>((resolve) => { server.listen(0, resolve); });
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => { server.close(() => { resolve(); }); });
  return port;
}

async function firstReport(child: ChildProcessByStdio<null, Readable, null>): Promise<unknown> {
  let text = "";
  for await (const chunk of child.stdout) {
    text += String(chunk);
    if (text.endsWith("}\n")) return parseJson(text);
  }
  throw new Error(`device exited before reporting: ${text}`);
}

async function hmrSocket(url: string): Promise<WebSocket> {
  const client = await (await fetch(new URL("@vite/client", url))).text();
  const token = /const wsToken = "([^"]+)"/.exec(client)?.[1] ?? "";
  return new WebSocket(`${url.replace(/^http/, "ws")}?token=${token}`, "vite-hmr");
}

interface HmrMessage {
  readonly type: string;
  readonly event?: string;
  readonly data?: { readonly css?: string };
  readonly updates?: readonly { readonly path: string; readonly acceptedPath?: string }[];
}

function nextHmrMessage(socket: WebSocket, matches: (message: HmrMessage) => boolean): Promise<HmrMessage> {
  return new Promise((resolve) => {
    const listen = (event: MessageEvent<string>) => {
      const message = parseJson(event.data) as HmrMessage;
      if (!matches(message)) return;
      socket.removeEventListener("message", listen);
      resolve(message);
    };
    socket.addEventListener("message", listen);
  });
}

function scratchApp(): { readonly root: string; readonly app: string; readonly tokens: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tokens-hmr-"));
  const app = path.join(root, "apps/app");
  const design = path.join(root, "packages/design-system");
  const modules = path.join(templateRoot, "apps/app/node_modules");
  for (const file of ["tsconfig.base.json", "apps/app/package.json", "apps/app/tsconfig.json", "apps/app/vite.config.ts", "apps/app/index.html", "apps/app/src", "apps/app/gen", "packages/design-system/package.json", "packages/design-system/tokens.json", "packages/design-system/design.md"]) {
    fs.cpSync(path.join(templateRoot, file), path.join(root, file), { recursive: true });
  }
  fs.symlinkSync(fs.realpathSync(path.join(templateRoot, "packages/design-system/node_modules")), path.join(design, "node_modules"));
  const installed = fs.readdirSync(modules).filter((name) => !name.startsWith("."))
    .flatMap((name) => name.startsWith("@") ? fs.readdirSync(path.join(modules, name)).map((scoped) => `${name}/${scoped}`) : [name]);
  for (const name of installed) {
    const link = path.join(app, "node_modules", name);
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(name === "@repo/design-system" ? design : fs.realpathSync(path.join(modules, name)), link);
  }
  buildTokenProject(design);
  const greeterMain = [
    'import { Layer, ManagedRuntime } from "effect";',
    'import * as KeyValueStore from "effect/persistence/KeyValueStore";',
    'import { StrictMode } from "react";',
    'import { flushSync } from "react-dom";',
    'import { createRoot } from "react-dom/client";',
    'import { ready } from "../gen/app.react.ts";',
    'import { App } from "./App.tsx";',
    'import { greeter, linked } from "./greeter.vibe";',
    'import { nameIn } from "./link.ts";',
    'import "./main.css";',
    'const root = createRoot(document.getElementById("root")!);',
    "const runtimeOf = (layer: typeof greeter) => ManagedRuntime.make(Layer.provide(layer, KeyValueStore.layerStorage(() => localStorage)));",
    "type Greeter = ReturnType<typeof runtimeOf>;",
    "let latest = runtimeOf(greeter);",
    "let showing: Greeter | undefined;",
    "const carried = nameIn(location.search);",
    'const opened = carried ? latest.runPromiseExit(linked({ type: "greet", name: carried })) : Promise.resolve(undefined);',
    "async function show(runtime: Greeter) {",
    "  const greeted = await opened;",
    "  await ready(runtime);",
    "  if (runtime !== latest) return runtime.dispose();",
    "  flushSync(() => root.render(<StrictMode><App runtime={runtime} greeted={greeted} /></StrictMode>));",
    "  const previous = showing;",
    "  showing = runtime;",
    "  return previous?.dispose();",
    "}",
    "void show(latest);",
    'import.meta.hot?.accept("./greeter.vibe", (saved) => {',
    "  if (saved === undefined) return;",
    '  if (!Layer.isLayer(saved.greeter)) return import.meta.hot!.invalidate("greeter.vibe no longer exports greeter");',
    "  latest = runtimeOf(saved.greeter as typeof greeter);",
    "  void show(latest);",
    "});",
    "",
  ].join("\n");
  fs.writeFileSync(path.join(app, "src/main.tsx"), greeterMain);
  return { root, app, tokens: path.join(design, "tokens.json") };
}

function scratchProject(proxied: number): { readonly root: string; readonly main: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "device-project-"));
  const files: Readonly<Record<string, string>> = {
    "package.json": JSON.stringify({ name: "scratch", private: true, type: "module", packageManager: "pnpm@10.24.0" }),
    "pnpm-workspace.yaml": "packages:\n  - apps/*\n",
    "turbo.json": JSON.stringify({ tasks: { build: {} } }),
    "spec/index.md": "# Scratch\n",
    "apps/app/package.json": JSON.stringify({ name: "@repo/app", private: true, type: "module" }),
    "apps/app/index.html": "<!doctype html>\n<title>Scratch</title>\n",
    "apps/app/vite.config.ts": `export default { server: { watch: { usePolling: true, interval: 50 }, proxy: { "/api": "http://localhost:${String(proxied)}" } } };\n`,
  };
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), content);
  }
  fs.cpSync(path.join(templateRoot, "packages/cli/src"), path.join(root, "packages/cli/src"), { recursive: true });
  fs.symlinkSync(fs.realpathSync(path.join(templateRoot, "packages/cli/node_modules")), path.join(root, "packages/cli/node_modules"));
  fs.mkdirSync(path.join(root, "node_modules"));
  fs.symlinkSync(path.dirname(path.dirname(createRequire(path.join(templateRoot, "package.json")).resolve("turbo/bin/turbo"))), path.join(root, "node_modules/turbo"));
  return { root, main: path.join(root, "packages/cli/src/main.ts") };
}

interface FakeDevices {
  readonly dir: string;
  readonly env: NodeJS.ProcessEnv;
  readonly answer: (command: string, output: string) => void;
  readonly fail: (command: string, error: string) => void;
  readonly calls: () => readonly string[];
  readonly emulatorDies: (dies: boolean) => void;
  readonly install: (file: string) => void;
  readonly remove: () => void;
}

function fakeDevices(): FakeDevices {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fake-devices-"));
  const sdk = path.join(dir, "sdk");
  const script = [
    "#!/bin/sh",
    'echo "$(basename "$0") $*" >> "$FAKE_DEVICES/calls"',
    'answer="$FAKE_DEVICES/answers/$(echo "$(basename "$0") $*" | tr / _)"',
    '[ -f "$answer" ] && cat "$answer"',
    '[ -f "$answer.fail" ] && { cat "$answer.fail" >&2; exit 1; }',
    'dies="$FAKE_DEVICES/emulator-dies"',
    'case "$*" in "-avd "*) [ -f "$dies" ] && exit 1;; *wait-for-device*) [ -f "$dies" ] || exit 0;; track-devices) ;; *) exit 0;; esac',
    'echo $$ >> "$FAKE_DEVICES/sleepers"',
    "exec sleep 600",
  ].join("\n");
  const install = (file: string) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, script, { mode: 0o755 });
  };
  for (const tool of ["bin/xcrun", "bin/defaults", "bin/open", "sdk/platform-tools/adb", "sdk/emulator/emulator"]) install(path.join(dir, tool));
  fs.mkdirSync(path.join(dir, "answers"));
  return {
    dir,
    env: { ...process.env, PATH: `${path.join(dir, "bin")}${path.delimiter}${process.env.PATH ?? ""}`, ANDROID_HOME: sdk, ANDROID_SDK_ROOT: "", FAKE_DEVICES: dir, TMPDIR: dir },
    answer: (command, output) => { fs.writeFileSync(path.join(dir, "answers", command.replaceAll("/", "_")), output); },
    fail: (command, error) => { fs.writeFileSync(path.join(dir, "answers", `${command.replaceAll("/", "_")}.fail`), error); },
    calls: () => (fs.existsSync(path.join(dir, "calls")) ? fs.readFileSync(path.join(dir, "calls"), "utf8").trim().split("\n") : []),
    emulatorDies: (dies) => { if (dies) fs.writeFileSync(path.join(dir, "emulator-dies"), ""); else fs.rmSync(path.join(dir, "emulator-dies")); },
    install,
    remove: () => {
      const sleepers = fs.existsSync(path.join(dir, "sleepers")) ? fs.readFileSync(path.join(dir, "sleepers"), "utf8").trim().split("\n") : [];
      for (const pid of sleepers) {
        try {
          process.kill(Number(pid));
        } catch {
          continue;
        }
      }
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function trackedListing(listing: string): string {
  return `${listing.length.toString(16).padStart(4, "0")}${listing}`;
}

function simulatorList(booted: readonly string[]): string {
  const device = (udid: string, name: string) => ({ udid, name, state: booted.includes(udid) ? "Booted" : "Shutdown", isAvailable: true });
  return JSON.stringify({
    devices: {
      "com.apple.CoreSimulator.SimRuntime.iOS-18-1": [device("OLD-PHONE", "iPhone 16 Pro")],
      "com.apple.CoreSimulator.SimRuntime.iOS-26-4": [device("AGENT-SIM", "Agent Deeplinks T3"), device("NEW-PHONE", "iPhone 17 Pro")],
      "com.apple.CoreSimulator.SimRuntime.watchOS-11-1": [device("WATCH", "Apple Watch")],
    },
  });
}

describe("project CLI", () => {
  test("lists registered commands in human and JSON help output", async () => {
    const human = createRecorder();
    expect(await runCli({ argv: ["--help"], commands, rootDir: templateRoot, cwd: templateRoot, io: human.io })).toBe(0);
    expect(human.out()).toContain("Usage: pnpm cli <command> [options]");
    expect(human.out()).toContain("status");

    const structured = createRecorder();
    expect(await runCli({ argv: ["help", "--json"], commands, rootDir: templateRoot, cwd: templateRoot, io: structured.io })).toBe(0);
    expect(parseJson(structured.out())).toEqual({
      ok: true,
      command: "help",
      data: {
        commands: [
          {
            name: "status",
            summary: "Inspect workspace packages, specs, and generated outputs",
            usage: "pnpm cli status [--package <name|path>] [--json]",
            flags: {
              package: {
                kind: "string",
                short: "p",
                description: "Filter to one workspace package by name or relative path",
              },
            },
          },
          {
            name: "deploy",
            summary: "Plan, deploy, verify, or destroy Cloudflare infrastructure via Alchemy",
            usage: "pnpm cli deploy [--stage <name>] [--dry-run] [--verify] [--destroy] [--url <url>] [--json]",
            flags: {
              stage: {
                kind: "string",
                short: "s",
                description: "Target stage (defaults to worktree-scoped dev_<user>_<worktree>)",
              },
              "dry-run": {
                kind: "boolean",
                description: "Run `alchemy plan` without mutating cloud resources",
              },
              verify: {
                kind: "boolean",
                description: "Verify live HTTP endpoints after deploy (or verify --url directly)",
              },
              destroy: {
                kind: "boolean",
                description: "Destroy resources for the target stage",
              },
              url: {
                kind: "string",
                description: "Explicit base URL to verify when running --verify",
              },
            },
          },
          {
            name: "device",
            summary: "Serve the app on the local network with hot reload, and print a QR code for a phone",
            usage: "pnpm cli device [--app <path>] [--port <number>] [--host <address>] [--ios] [--android] [--target <device>] [--https] [--json]",
            flags: {
              app: { kind: "string", short: "a", description: "App package to serve (defaults to apps/app)" },
              port: { kind: "string", short: "p", description: "Port to serve on, and no other (defaults to the app's Vite port, or the next free one)" },
              host: { kind: "string", description: "IPv4 address to serve on (defaults to every network address, Wi-Fi and Ethernet listed first)" },
              ios: { kind: "boolean", description: "Open the app in an iOS Simulator, booting one if none is" },
              android: { kind: "boolean", description: "Open the app in an Android emulator, or a phone attached over USB, booting the only AVD if none is attached" },
              target: { kind: "string", description: "The simulator's name or UDID, or the AVD's name or adb serial, to open with --ios or --android" },
              https: { kind: "boolean", description: "Serve over HTTPS with a self-signed certificate, for what a phone's browser allows only on a secure page" },
            },
          },
          {
            name: "prepare-vivari",
            summary: "Prepare Vivari preview service worker, bridge files, and Bug A Request-shimmed worker assets",
            usage: "pnpm cli prepare-vivari [--app <path>] [--force] [--offline] [--sync-public] [--json]",
            flags: {
              app: { kind: "string", short: "a", description: "App package directory to prepare (defaults to apps/app)" },
              force: { kind: "boolean", description: "Rebuild cached Vivari bridge files and npm pack even if already stamped" },
              offline: { kind: "boolean", description: "Skip remote GitHub fetch when local bridge cache is unavailable" },
              "sync-public": { kind: "boolean", description: "Also mirror worker assets and vendor pack into public/assets and public/vendor" },
            },
          },
          {
            name: "doctor-cloud",
            summary: "Check Vivari assets, Bug A shim, cloud env readiness, and Cloudflare/Alchemy status without printing secrets",
            usage: "pnpm cli doctor-cloud [--app <path>] [--env-file <path>] [--strict] [--verify-live] [--json]",
            flags: {
              app: { kind: "string", short: "a", description: "App package directory to inspect (defaults to apps/app)" },
              "env-file": { kind: "string", description: "Explicit env file to inspect instead of .env/.env.local/.dev.vars + process.env" },
              strict: { kind: "boolean", description: "Exit non-zero unless all production cloud credentials are configured" },
              "verify-live": { kind: "boolean", description: "Probe configured OpenRouter, Stripe, and Cloudflare keys against live APIs without printing secrets" },
            },
          },
          {
            name: "predeploy-check",
            summary: "Audit production config parity, fail-closed safety rails, and Vivari/build readiness 100% offline",
            usage: "pnpm cli predeploy-check [--app <path>] [--env-file <path>] [--strict] [--json]",
            flags: {
              app: { kind: "string", short: "a", description: "App package directory to inspect (defaults to apps/app)" },
              "env-file": { kind: "string", description: "Candidate production env file to audit offline without printing secrets or calling live APIs" },
              strict: { kind: "boolean", description: "Exit non-zero if any check warns or fails" },
            },
          },
          {
            name: "setup-stripe",
            summary: "Idempotently create vibecel Stripe products and prices and write STRIPE_PRICE_* keys into .env",
            usage: "pnpm cli setup-stripe [--dry-run] [--env-file <path>] [--json]",
            flags: {
              "dry-run": { kind: "boolean", description: "Print planned Stripe products and prices without calling Stripe or writing .env" },
              "env-file": { kind: "string", description: "Target env file to read and update (defaults to repo root .env)" },
            },
          },
          {
            name: "verify-vivari",
            summary: "Run live Chromium Playwright E2E proofs for Bug A (Next.js App Router JSON) and Bug B (blank iframe crash recovery)",
            usage: "pnpm cli verify-vivari [--only <bug-a|bug-b>] [--json]",
            flags: {
              only: { kind: "string", description: "Run a single proof (bug-a or bug-b)" },
            },
          },
        ],
      },
    });

    const single = createRecorder();
    expect(await runCli({ argv: ["status", "--help", "--json"], commands, rootDir: templateRoot, cwd: templateRoot, io: single.io })).toBe(0);
    expect(parseJson(single.out())).toEqual({
      ok: true,
      command: "help",
      data: {
        name: "status",
        summary: "Inspect workspace packages, specs, and generated outputs",
        usage: "pnpm cli status [--package <name|path>] [--json]",
        flags: {
          package: {
            kind: "string",
            short: "p",
            description: "Filter to one workspace package by name or relative path",
          },
        },
      },
    });
  });

  test("status inspects workspace packages and specs and supports filtering", async () => {
    const all = createRecorder();
    expect(await runCli({ argv: ["status", "--json"], commands, rootDir: templateRoot, cwd: templateRoot, io: all.io })).toBe(0);
    const parsed = parseJson(all.out()) as {
      readonly ok: boolean;
      readonly command: string;
      readonly data: {
        readonly project: string;
        readonly specs: readonly string[];
        readonly packages: readonly { readonly name: string; readonly path: string }[];
      };
    };
    expect(parsed.ok).toBe(true);
    expect(parsed.command).toBe("status");
    expect(parsed.data.specs).toContain("spec/index.md");
    expect(parsed.data.packages.map((pkg) => pkg.name)).toEqual([
      "@repo/api",
      "@repo/app",
      "@repo/ai-gateway",
      "@repo/billing",
      "@repo/cli",
      "@repo/cloud-integrations",
      "@repo/context-engine",
      "@repo/contracts",
      "@repo/db",
      "@repo/design-system",
      "@repo/ui",
      "@repo/vivari-studio",
    ]);

    const filtered = createRecorder();
    expect(await runCli({ argv: ["status", "-p", "@repo/app", "--json"], commands, rootDir: templateRoot, cwd: templateRoot, io: filtered.io })).toBe(0);
    const filteredParsed = parseJson(filtered.out()) as {
      readonly ok: boolean;
      readonly command: string;
      readonly data: {
        readonly packages: readonly { readonly name: string; readonly path: string }[];
      };
    };
    expect(filteredParsed.ok).toBe(true);
    expect(filteredParsed.command).toBe("status");
    expect(filteredParsed.data.packages.map((pkg) => ({ name: pkg.name, path: pkg.path }))).toEqual([
      { name: "@repo/app", path: "apps/app" },
    ]);

    const missing = createRecorder();
    expect(await runCli({ argv: ["status", "--package", "@repo/missing", "--json"], commands, rootDir: templateRoot, cwd: templateRoot, io: missing.io })).toBe(1);
    const missingParsed = parseJson(missing.out()) as { readonly ok: boolean; readonly command: string; readonly error: string };
    expect(missingParsed.ok).toBe(false);
    expect(missingParsed.command).toBe("status");
    expect(missingParsed.error).toContain("@repo/missing");
  });

  test("returns exit code 2 on unknown commands and unknown flags", async () => {
    const unknownCmd = createRecorder();
    expect(await runCli({ argv: ["nope"], commands, rootDir: templateRoot, cwd: templateRoot, io: unknownCmd.io })).toBe(2);
    expect(unknownCmd.err()).toContain('Unknown command "nope"');

    const unknownFlag = createRecorder();
    expect(await runCli({ argv: ["status", "--bogus", "--json"], commands, rootDir: templateRoot, cwd: templateRoot, io: unknownFlag.io })).toBe(2);
    expect(parseJson(unknownFlag.out())).toMatchObject({
      ok: false,
      command: "status",
    });

    const failing = defineCommand({
      name: "boom",
      summary: "Throws at runtime",
      run: () => {
        throw new Error("corrupt state");
      },
    });

    const textFailure = createRecorder();
    expect(await runCli({ argv: ["boom"], commands: [failing], rootDir: templateRoot, cwd: templateRoot, io: textFailure.io })).toBe(1);
    expect(textFailure.err()).toBe("error: corrupt state\n");

    const jsonFailure = createRecorder();
    expect(await runCli({ argv: ["boom", "--json"], commands: [failing], rootDir: templateRoot, cwd: templateRoot, io: jsonFailure.io })).toBe(1);
    expect(parseJson(jsonFailure.out())).toEqual({
      ok: false,
      command: "boom",
      error: "corrupt state",
    });
  });

  test("defineCommand parses typed flags and positionals for custom levers", async () => {
    const custom = defineCommand({
      name: "echo",
      summary: "Echo input",
      flags: {
        upper: { kind: "boolean", short: "u", description: "Uppercase output" },
        prefix: { kind: "string", description: "Prefix text" },
      },
      run: ({ flags, positionals }) => {
        const joined = positionals.join(" ");
        const body = flags.upper ? joined.toUpperCase() : joined;
        const text = flags.prefix ? `${flags.prefix}:${body}` : body;
        return { ok: true, data: { text }, lines: [text] };
      },
    });

    const recorded = createRecorder();
    expect(await runCli({
      argv: ["echo", "-u", "--prefix", "ok", "hello", "world"],
      commands: [custom],
      rootDir: templateRoot,
      cwd: templateRoot,
      io: recorded.io,
    })).toBe(0);
    expect(recorded.out()).toBe("ok:HELLO WORLD\n");

    const flagValue = createRecorder();
    expect(await runCli({
      argv: ["echo", "--prefix=--help", "hi"],
      commands: [custom],
      rootDir: templateRoot,
      cwd: templateRoot,
      io: flagValue.io,
    })).toBe(0);
    expect(flagValue.out()).toBe("--help:hi\n");

    const ambiguousFlagValue = createRecorder();
    expect(await runCli({
      argv: ["echo", "--prefix", "--help", "hi"],
      commands: [custom],
      rootDir: templateRoot,
      cwd: templateRoot,
      io: ambiguousFlagValue.io,
    })).toBe(2);
    expect(ambiguousFlagValue.out()).toBe("");

    const bundledHelp = createRecorder();
    expect(await runCli({
      argv: ["echo", "-uh"],
      commands: [custom],
      rootDir: templateRoot,
      cwd: templateRoot,
      io: bundledHelp.io,
    })).toBe(0);
    expect(bundledHelp.out()).toContain("Usage: pnpm cli echo [options]");

    const passthrough = createRecorder();
    expect(await runCli({
      argv: ["echo", "--", "--help"],
      commands: [custom],
      rootDir: templateRoot,
      cwd: templateRoot,
      io: passthrough.io,
    })).toBe(0);
    expect(passthrough.out()).toBe("--help\n");

    expect(() => defineCommand({ name: "help", summary: "Reserved", run: () => ({ ok: true, data: null }) })).toThrow();
    expect(() => defineCommand({
      name: "bad",
      summary: "Reserved flag",
      flags: { json: { kind: "boolean", description: "Reserved" } },
      run: () => ({ ok: true, data: null }),
    })).toThrow();
    expect(() => defineCommand({
      name: "bad-short",
      summary: "Reserved short",
      flags: { header: { kind: "string", short: "h", description: "Reserved" } },
      run: () => ({ ok: true, data: null }),
    })).toThrow();
    await expect(runCli({
      argv: ["echo"],
      commands: [custom, custom],
      rootDir: templateRoot,
      cwd: templateRoot,
      io: createRecorder().io,
    })).rejects.toThrow(/Duplicate CLI command/);
  });

  test("executes directly on Node 26 via src/main.ts", () => {
    const stdout = execFileSync(process.execPath, [mainPath, "status", "--json"], {
      cwd: templateRoot,
      encoding: "utf8",
    });
    const parsed = parseJson(stdout) as {
      readonly ok: boolean;
      readonly command: string;
      readonly data: {
        readonly packages: readonly { readonly name: string }[];
      };
    };
    expect(parsed.ok).toBe(true);
    expect(parsed.command).toBe("status");
    expect(parsed.data.packages.map((pkg) => pkg.name)).toContain("@repo/cli");
  });

  test("device serves the app with its hot-reload socket, forwards it to each attached Android device until it stops, reuses that server without building or changing directory, opens it in the iOS Simulator and an Android emulator it chooses, serves it over HTTPS, and refuses a port another project's server of the same app name holds, while the app's own dev server, as pnpm dev starts it, tells its folder only to a request from this computer that names it by an address or localhost and that no page sent", async () => {
    const deviceArgs = (port: string) => [mainPath, "device", "--json", "--host", "127.0.0.1", "--port", port];
    const appDir = path.join(templateRoot, "apps/app");
    const dev = await (await import("vite")).createServer({ root: appDir, configFile: path.join(appDir, "vite.config.ts"), logLevel: "silent", server: { host: "127.0.0.1", port: await freePort(), strictPort: true, allowedHosts: true } });
    try {
      await dev.listen();
      const devPort = (dev.httpServer?.address() as AddressInfo).port;
      const folderFor = (host: string, headers: http.OutgoingHttpHeaders = {}) => new Promise<string>((resolve, reject) => {
        http.get({ host: "127.0.0.1", port: devPort, path: "/__vibestack/app-dir", headers: { host: `${host}:${String(devPort)}`, ...headers } }, (response) => { void readText(response).then(resolve, reject); }).once("error", reject);
      });
      const answered = { localhost: await folderFor("localhost"), address: await folderFor("127.0.0.1"), rebound: await folderFor("rebind.example"), page: await folderFor("localhost", { origin: "http://localhost:1" }), fetched: await folderFor("localhost", { "sec-fetch-site": "same-site" }) };
      const told = (answer: string) => answer.includes(fs.realpathSync(appDir));
      expect({ ...answered, rebound: told(answered.rebound), page: told(answered.page), fetched: told(answered.fetched) }).toEqual({ localhost: fs.realpathSync(appDir), address: fs.realpathSync(appDir), rebound: false, page: false, fetched: false });
    } finally {
      await dev.close();
    }
    const devices = fakeDevices();
    const other = http.createServer((_req, res) => { res.end(JSON.stringify({ name: "@repo/app" })); });
    await new Promise<void>((resolve) => { other.listen(0, "127.0.0.1", resolve); });
    try {
      const otherPort = String((other.address() as AddressInfo).port);
      const refused = spawnSync(process.execPath, deviceArgs(otherPort), { cwd: templateRoot, encoding: "utf8", env: devices.env, timeout: 300_000 });
      expect({ status: refused.status, report: parseJson(refused.stdout), calls: devices.calls() }).toEqual({ status: 1, report: { ok: false, command: "device", error: `port ${otherPort} is in use by another server: pass a free --port.` }, calls: [] });
    } finally {
      await new Promise<void>((resolve) => { other.close(() => { resolve(); }); });
    }

    const port = String(await freePort());
    const args = deviceArgs(port);
    const local = `http://localhost:${port}/`;
    const forwardPhone = `adb -s PHONE-1 reverse tcp:${port} tcp:${port}`;
    const phones = "PHONE-1\tdevice\nPHONE-2\tunauthorized\n";
    devices.answer("adb devices", `List of devices attached\n${phones}\n`);
    devices.answer("adb track-devices", [phones, "", phones].map(trackedListing).join(""));
    const serving = (serveArgs: readonly string[]) => spawn(process.execPath, serveArgs, { cwd: templateRoot, env: devices.env, stdio: ["ignore", "pipe", "inherit"] });
    const first = serving(args);
    try {
      const started = await firstReport(first) as { readonly data: { readonly urls: readonly [string, ...string[]] } };
      expect(started).toMatchObject({ ok: true, command: "device", data: { app: "apps/app", reused: false, port: Number(port), urls: [`http://127.0.0.1:${port}/`], forwarded: [{ serial: "PHONE-1", ports: [Number(port), 4325], url: local }] } });
      expect(started).not.toHaveProperty("data.usb");
      const [url] = started.data.urls;
      expect((await fetch(url)).status).toBe(200);
      const socket = await hmrSocket(url);
      const [message] = await once(socket, "message") as [MessageEvent<string>];
      socket.close();
      expect(parseJson(message.data)).toEqual({ type: "connected" });

      const again = parseJson(execFileSync(process.execPath, args, { cwd: templateRoot, encoding: "utf8", env: devices.env, timeout: 300_000 }));
      expect(again).toEqual({ ...started, data: { ...started.data, reused: true } });

      devices.answer("xcrun simctl list devices available --json", simulatorList(["AGENT-SIM", "NEW-PHONE"]));
      devices.answer("adb devices", "List of devices attached\n\n");
      devices.answer("emulator -list-avds", "INFO    | Storing crashdata in: /tmp/crash\nPixel_API_35\nOther_AVD\n");
      const ambiguous = (platform: string) => spawnSync(process.execPath, [...args, `--${platform}`], { cwd: templateRoot, encoding: "utf8", env: devices.env, timeout: 60_000 });
      for (const [platform, listed] of [["ios", "Agent Deeplinks T3 (AGENT-SIM), iPhone 17 Pro (NEW-PHONE)"], ["android", "AVDs: Pixel_API_35, Other_AVD"]] as const) {
        const refused = ambiguous(platform);
        expect(refused.status).toBe(2);
        expect((parseJson(refused.stdout) as { readonly error: string }).error).toContain(listed);
      }
      const fresh = spawnSync(process.execPath, [mainPath, "device", "--host", "127.0.0.1", "--port", String(await freePort()), "--android"], { cwd: templateRoot, encoding: "utf8", env: devices.env, timeout: 60_000 });
      expect({ status: fresh.status, err: fresh.stderr }).toEqual({ status: 2, err: "error: Pass --target with the device to open (attached: none; AVDs: Pixel_API_35, Other_AVD).\n" });

      const earlier = devices.calls().length;
      devices.answer("xcrun simctl list devices available --json", simulatorList([]));
      devices.answer("emulator -list-avds", "Pixel_API_35\n");
      const opened = parseJson(execFileSync(process.execPath, [...args, "--ios", "--android"], { cwd: templateRoot, encoding: "utf8", env: devices.env, timeout: 300_000 })) as { readonly data: { readonly opened: readonly [unknown, { readonly device: string }] } };
      const serial = opened.data.opened[1].device;
      expect(opened).toMatchObject({
        ok: true,
        data: {
          reused: true,
          opened: [
            { platform: "ios", device: "NEW-PHONE", name: "iPhone 17 Pro", booted: true, url: local },
            { platform: "android", device: expect.stringMatching(/^emulator-\d+$/) as string, name: "Pixel_API_35", booted: true, url: local },
          ],
          forwarded: [{ serial, ports: [Number(port), 4325], url: local }],
        },
      });
      expect(opened).not.toHaveProperty("data.usb");
      const calls = devices.calls().slice(earlier);
      expect(calls).toContain(`emulator -avd Pixel_API_35 -port ${serial.replace("emulator-", "")}`);
      expect(calls.filter((call) => !call.startsWith("emulator -avd"))).toEqual([
        "xcrun simctl list devices available --json",
        "defaults read com.apple.iphonesimulator CurrentDeviceUDID",
        "adb devices",
        "emulator -list-avds",
        "xcrun simctl bootstatus NEW-PHONE -b",
        "open -a Simulator --args -CurrentDeviceUDID NEW-PHONE",
        `adb -s ${serial} wait-for-device shell while [ "$(getprop sys.boot_completed)" != 1 ]; do sleep 1; done`,
        "xcrun simctl launch NEW-PHONE com.apple.mobilesafari",
        `xcrun simctl openurl NEW-PHONE ${local}`,
        `adb -s ${serial} reverse tcp:${port} tcp:${port}`,
        `adb -s ${serial} reverse tcp:4325 tcp:4325`,
        `adb -s ${serial} shell am start -a android.intent.action.VIEW -d ${local}`,
        "adb devices",
      ]);

      const booting = devices.calls().length;
      devices.answer("adb devices", "List of devices attached\nemulator-5560\toffline\n\n");
      devices.answer("adb -s emulator-5560 emu avd name", "Pixel_API_35\r\nOK\r\n");
      const attached = parseJson(execFileSync(process.execPath, [...args, "--android", "--target", "Pixel_API_35"], { cwd: templateRoot, encoding: "utf8", env: devices.env, timeout: 300_000 }));
      expect(attached).toMatchObject({ ok: true, data: { opened: [{ platform: "android", device: "emulator-5560", name: "Pixel_API_35", booted: false, url: local }] } });
      expect(devices.calls().slice(booting).filter((call) => call.startsWith("emulator") || call.includes(" reverse "))).toEqual(["emulator -list-avds", `adb -s emulator-5560 reverse tcp:${port} tcp:${port}`, "adb -s emulator-5560 reverse tcp:4325 tcp:4325"]);

      const run = (extra: readonly string[], runArgs: readonly string[] = args) => spawnSync(process.execPath, [...runArgs, ...extra], { cwd: templateRoot, encoding: "utf8", env: devices.env, timeout: 300_000 });
      const refusal = (ran: ReturnType<typeof run>) => ({ status: ran.status, error: (parseJson(ran.stdout) as { readonly error: string }).error });
      const beforeRefusals = devices.calls().length;
      expect(refusal(run(["--ios", "--android", "--target", "Pixel_API_35"]))).toEqual({ status: 2, error: "--target names one device: pass it with --ios or with --android." });
      expect(refusal(run(["--ios"], [mainPath, "device", "--json", "--host", "192.0.2.1", "--port", port]))).toEqual({ status: 2, error: "--ios and --android open the app at localhost, which a server on --host 192.0.2.1 does not answer: pass --host 127.0.0.1, or no --host." });
      expect(refusal(run(["--ios", "--https"]))).toEqual({ status: 2, error: "--ios and --android open localhost, which a browser already treats as secure: drop --https." });
      expect(devices.calls()).toHaveLength(beforeRefusals);

      devices.answer("defaults read com.apple.iphonesimulator CurrentDeviceUDID", "OLD-PHONE\n");
      const openedIos = (extra: readonly string[]) => (parseJson(run(["--ios", ...extra]).stdout) as { readonly data: { readonly opened: readonly [{ readonly device: string }] } }).data.opened[0].device;
      expect([openedIos([]), openedIos(["--target", "iPhone 17 Pro"]), openedIos(["--target", "OLD-PHONE"])]).toEqual(["OLD-PHONE", "NEW-PHONE", "OLD-PHONE"]);

      devices.answer("adb devices", "List of devices attached\n\n");
      devices.emulatorDies(true);
      const died = refusal(run(["--android"]));
      devices.emulatorDies(false);
      expect(died).toEqual({ status: 1, error: expect.stringMatching(new RegExp(`^The emulator stopped before Pixel_API_35 booted; its output is in ${devices.dir}/vibestack-emulator-\\w+/Pixel_API_35\\.log\\.$`)) as string });

      devices.answer("adb devices", "List of devices attached\nemulator-5560\tdevice\n\n");
      devices.answer(`adb -s emulator-5560 shell am start -a android.intent.action.VIEW -d ${local}`, "Starting: Intent { act=android.intent.action.VIEW }\nError: Activity not started, unable to resolve Intent\n");
      expect(refusal(run(["--android"]))).toEqual({ status: 1, error: `emulator-5560 could not open ${local}: Starting: Intent { act=android.intent.action.VIEW }\nError: Activity not started, unable to resolve Intent` });

      const unnamed = devices.calls().length;
      devices.fail("adb -s emulator-5560 emu avd name", "error: connection refused\n");
      expect(refusal(run(["--android", "--target", "Pixel_API_35"]))).toEqual({ status: 1, error: "emulator-5560 did not say which AVD it runs, so Pixel_API_35 may be running there already: pass --target emulator-5560 to open it. error: connection refused" });
      expect(devices.calls().slice(unnamed).filter((call) => call.startsWith("emulator -avd"))).toEqual([]);

      const human = createRecorder();
      const cwd = process.cwd();
      for (const name of ["PATH", "ANDROID_HOME", "ANDROID_SDK_ROOT", "FAKE_DEVICES"]) vi.stubEnv(name, devices.env[name]);
      expect(await runCli({ argv: ["device", "--app", "apps/app", "--host", "127.0.0.1", "--port", port], commands, rootDir: templateRoot, cwd: templateRoot, io: human.io })).toBe(0);
      expect({ cwd: process.cwd(), built: human.err() }).toEqual({ cwd, built: "" });
      expect(human.out()).toContain(`Android emulator: pnpm cli device --android --app apps/app --port ${port} --host 127.0.0.1`);
      expect(human.out().includes(`iOS Simulator: pnpm cli device --ios --app apps/app --port ${port} --host 127.0.0.1`)).toBe(process.platform === "darwin");

      const securePort = String(await freePort());
      const secureArgs = [...deviceArgs(securePort), "--https"];
      const secure = serving(secureArgs);
      try {
        const secured = { ok: true, data: { port: Number(securePort), urls: [`https://127.0.0.1:${securePort}/`] } };
        expect(await firstReport(secure)).toMatchObject({ ...secured, data: { ...secured.data, reused: false } });
        expect(parseJson(run([], secureArgs).stdout)).toMatchObject({ ...secured, data: { ...secured.data, reused: true } });
        expect(refusal(run([], deviceArgs(securePort)))).toEqual({ status: 1, error: `port ${securePort} is in use by another server: pass a free --port.` });
      } finally {
        secure.kill();
        await once(secure, "exit");
      }

      first.kill();
      expect(await once(first, "exit")).toEqual([0, null]);
      expect(devices.calls().filter((call) => call.includes("PHONE-") && call.endsWith(`tcp:${port}`))).toEqual([forwardPhone, forwardPhone, forwardPhone, `adb -s PHONE-1 reverse --remove tcp:${port}`]);
    } finally {
      vi.unstubAllEnvs();
      first.kill();
      devices.remove();
    }
  }, 600_000);

  test("device in a project of its own builds it, forwards the ports its Vite config proxies to, regenerates gen/ when a spec is saved, keeps its port and that watch across a Vite restart, removes its forwards when opening fails or it is interrupted, shows the addresses of --host 0.0.0.0, and does not reuse that server for --host 127.0.0.1", async () => {
    const devices = fakeDevices();
    const proxied = await freePort();
    const { root, main } = scratchProject(proxied);
    devices.install(path.join(root, "node_modules/.bin/spec"));
    devices.answer("adb devices", "List of devices attached\nemulator-5560\tdevice\n\n");
    devices.answer("adb -s emulator-5560 emu avd name", "Scratch_AVD\r\nOK\r\n");
    const device = (args: readonly string[]) => [main, "device", "--json", ...args];
    const reverses = (from: number, at: string) => devices.calls().slice(from).filter((call) => call.startsWith("adb -s emulator-5560 reverse ") && (call.endsWith(`tcp:${at}`) || call.endsWith(`tcp:${String(proxied)}`))).sort();
    const forwards = (at: string) => [`adb -s emulator-5560 reverse tcp:${at} tcp:${at}`, `adb -s emulator-5560 reverse tcp:${String(proxied)} tcp:${String(proxied)}`];
    const removals = (at: string) => [`adb -s emulator-5560 reverse --remove tcp:${at}`, `adb -s emulator-5560 reverse --remove tcp:${String(proxied)}`];
    const port = String(await freePort());
    const local = `http://localhost:${port}/`;
    const serving = spawn(process.execPath, device(["--host", "127.0.0.1", "--port", port, "--android"]), { cwd: root, env: devices.env, stdio: ["ignore", "pipe", "inherit"] });
    try {
      expect(await firstReport(serving)).toMatchObject({ ok: true, data: { reused: false, port: Number(port), opened: [{ platform: "android", device: "emulator-5560", name: "Scratch_AVD", booted: false, url: local }], forwarded: [{ serial: "emulator-5560", ports: [Number(port), proxied], url: local }] } });
      expect(reverses(0, port)).toEqual(forwards(port).sort());

      const generated = () => devices.calls().filter((call) => call === "spec gen --if-valid").length;
      fs.writeFileSync(path.join(root, "spec/lock.json"), "{}\n");
      fs.writeFileSync(path.join(root, "spec/index.md"), "# Scratch\n\nSaved.\n");
      await vi.waitFor(() => { expect(generated()).toBe(1); }, { timeout: 30_000, interval: 100 });

      const socket = await hmrSocket(local);
      await once(socket, "open");
      const restarted = once(socket, "close");
      fs.appendFileSync(path.join(root, "apps/app/vite.config.ts"), "\n");
      await restarted;
      await vi.waitFor(async () => { expect((await fetch(local)).status).toBe(200); }, { timeout: 30_000, interval: 100 });
      fs.writeFileSync(path.join(root, "spec/index.md"), "# Scratch\n\nSaved again.\n");
      await vi.waitFor(() => { expect(generated()).toBe(2); }, { timeout: 30_000, interval: 100 });

      const failing = String(await freePort());
      const failingUrl = `http://localhost:${failing}/`;
      devices.answer(`adb -s emulator-5560 shell am start -a android.intent.action.VIEW -d ${failingUrl}`, "Error: Activity not started\n");
      const beforeFailing = devices.calls().length;
      const failed = spawnSync(process.execPath, device(["--host", "127.0.0.1", "--port", failing, "--android"]), { cwd: root, encoding: "utf8", env: devices.env, timeout: 300_000 });
      expect({ status: failed.status, report: parseJson(failed.stdout), reverses: reverses(beforeFailing, failing) }).toEqual({ status: 1, report: { ok: false, command: "device", error: `emulator-5560 could not open ${failingUrl}: Error: Activity not started` }, reverses: [...forwards(failing), ...removals(failing)].sort() });

      const wide = String(await freePort());
      const networked = Object.values(os.networkInterfaces()).flat().some((entry) => entry?.family === "IPv4" && !entry.internal);
      const everywhere = spawn(process.execPath, device(["--host", "0.0.0.0", "--port", wide]), { cwd: root, env: devices.env, stdio: ["ignore", "pipe", "inherit"] });
      try {
        const report = await firstReport(everywhere) as { readonly data: { readonly urls: readonly string[] } };
        expect(report.data.urls.filter((url) => url.includes("0.0.0.0"))).toEqual([]);
        const narrowed = spawnSync(process.execPath, device(["--host", "127.0.0.1", "--port", wide]), { cwd: root, encoding: "utf8", env: devices.env, timeout: 300_000 });
        expect({ status: narrowed.status, report: parseJson(narrowed.stdout) }).toMatchObject(networked
          ? { status: 1, report: { ok: false, error: `The server on port ${wide} serves this app on every network address, which --host 127.0.0.1 keeps it off: stop it, or pass a free --port.` } }
          : { status: 0, report: { ok: true, data: { reused: true } } });
      } finally {
        everywhere.kill();
        await once(everywhere, "exit");
      }

      const beforeStop = devices.calls().length;
      serving.kill("SIGINT");
      expect(await once(serving, "exit")).toEqual([0, null]);
      expect(reverses(beforeStop, port)).toEqual(removals(port).sort());
    } finally {
      serving.kill();
      devices.remove();
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 600_000);

  test("a design token edit restyles the served app without a restart, a .vibe edit reaches the page as a hot update that its entry takes without running again, so the page does not reload and keeps what was typed and where focus was while the machine's state comes from the new layer, and a broken tokens.json shows as an error until it is fixed", async () => {
    const { root, app, tokens } = scratchApp();
    const { createServer } = await import("vite");
    const server = await createServer({ root: app, configFile: path.join(app, "vite.config.ts"), logLevel: "silent", server: { port: await freePort(), strictPort: true, watch: { usePolling: true, interval: 50 } } });
    try {
      await server.listen();
      const url = server.resolvedUrls?.local[0] ?? "";
      const stylesheet = async () => (await fetch(new URL("src/main.css", url))).text();
      const original = JSON.parse(fs.readFileSync(tokens, "utf8")) as { readonly color: { readonly light: Readonly<Record<string, string>> & { readonly primary: string }; readonly dark: Readonly<Record<string, string>> } };
      expect(await stylesheet()).toContain(`--primary: ${original.color.light.primary};`);

      const socket = await hmrSocket(url);
      await once(socket, "open");
      const primary = "oklch(0.45 0.2 277)";
      const fastRestyled = nextHmrMessage(
        socket,
        (message) => message.type === "custom" && message.event === "vibestack:tokens" && (message.data?.css?.includes(`--primary: ${primary};`) ?? false),
      );
      fs.writeFileSync(tokens, `${JSON.stringify({ ...original, color: { ...original.color, light: { ...original.color.light, primary } } }, null, 2)}\n`);
      await fastRestyled;
      await expect.poll(stylesheet, { timeout: 10_000 }).toContain(`--primary: ${primary};`);

      const structuralRestyled = nextHmrMessage(socket, (message) => message.updates?.some((update) => update.path === "/src/main.css") === true);
      const structural = `${JSON.stringify({
        ...original,
        color: {
          ...original.color,
          light: { ...original.color.light, primary, brand: "oklch(0.55 0.2 30)" },
          dark: { ...original.color.dark, brand: "oklch(0.75 0.18 30)" },
        },
      }, null, 2)}\n`;
      fs.writeFileSync(tokens, structural);
      await structuralRestyled;
      expect(await stylesheet()).toContain("--brand: oklch(0.55 0.2 30);");
      expect(fs.readFileSync(path.join(path.dirname(tokens), "generated/theme.css"), "utf8")).toContain("--color-brand");

      const loaded = await Promise.all(["src/main.tsx", "src/App.tsx", "src/greeter.vibe"].map((module) => fetch(new URL(module, url))));
      expect(loaded.map((response) => response.status)).toEqual([200, 200, 200]);
      const browser = await chromium.launch();
      try {
        const page = await browser.newPage();
        await page.goto(url);
        const named = page.getByLabel("Name");
        const greetings = () => page.getByLabel("Greetings").textContent();
        await named.fill("Ada");
        await page.getByRole("button", { name: "Greet" }).click();
        await expect.poll(greetings, { timeout: 10_000 }).toBe("1");
        await named.fill("Grace");
        await page.evaluate(() => Object.assign(window, { typedInto: document.activeElement }));
        const greeter = path.join(app, "src/greeter.vibe");
        const rewired = nextHmrMessage(socket, (message) => message.type === "full-reload" || message.updates?.some((update) => update.path === "/src/main.tsx") === true);
        fs.writeFileSync(greeter, fs.readFileSync(greeter, "utf8").replace('stored("greeter")', 'stored("greeted")'));
        expect((await rewired).updates?.filter((update) => update.path.endsWith(".tsx")).map((update) => `${update.path} takes ${update.acceptedPath ?? ""}`).sort())
          .toEqual(["/src/App.tsx takes /src/App.tsx", "/src/main.tsx takes /src/greeter.vibe"]);
        await expect.poll(greetings, { timeout: 10_000 }).toBe("0");
        expect(await page.evaluate(() => {
          const field = document.querySelector<HTMLInputElement>("input[aria-label=Name]");
          return { kept: "typedInto" in window && window.typedInto === field, typed: field?.value, focused: document.activeElement === field };
        })).toEqual({ kept: true, typed: "Grace", focused: true });
      } finally {
        await browser.close();
      }

      const refused = nextHmrMessage(socket, (message) => message.type === "error");
      fs.writeFileSync(tokens, "{");
      await refused;
      const restored = nextHmrMessage(socket, (message) => message.updates?.some((update) => update.path === "/src/main.css") === true);
      fs.writeFileSync(tokens, structural);
      await restored;
      socket.close();
      expect(await stylesheet()).toContain("--brand: oklch(0.55 0.2 30);");
    } finally {
      await server.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 120_000);

  test("deploy validates conflicting flags and verifies explicit endpoints", async () => {
    const conflict = createRecorder();
    expect(await runCli({
      argv: ["deploy", "--dry-run", "--destroy", "--json"],
      commands,
      rootDir: templateRoot,
      cwd: templateRoot,
      io: conflict.io,
    })).toBe(2);
    expect(parseJson(conflict.out())).toMatchObject({ ok: false, command: "deploy" });

    for (const blankArgv of [
      ["deploy", "--stage=", "--json"],
      ["deploy", "--stage=   ", "--json"],
      ["deploy", "--verify", "--url=", "--json"],
      ["deploy", "--verify", "--url=   ", "--json"],
    ]) {
      const blank = createRecorder();
      expect(await runCli({
        argv: blankArgv,
        commands,
        rootDir: templateRoot,
        cwd: templateRoot,
        io: blank.io,
      })).toBe(2);
      expect(parseJson(blank.out())).toMatchObject({ ok: false, command: "deploy" });
    }

    const server = http.createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end('<div id="root">ok</div>');
    });
    await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
    try {
      const { port } = server.address() as AddressInfo;
      const verified = createRecorder();
      expect(await runCli({
        argv: ["deploy", "--verify", "--url", `http://127.0.0.1:${String(port)}`, "--stage", "staging", "--json"],
        commands,
        rootDir: templateRoot,
        cwd: templateRoot,
        io: verified.io,
      })).toBe(0);
      expect(parseJson(verified.out())).toMatchObject({
        ok: true,
        command: "deploy",
        data: {
          stage: "staging",
          stageKind: "staging",
          receipt: { ok: true },
        },
      });
    } finally {
      await new Promise<void>((resolve) => { server.close(() => { resolve(); }); });
    }
  });

  test("prepare-vivari injects inspector into preview sw.js and patches process-worker Request shim", async () => {
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "prepare-vivari-test-"));
    try {
      const appDir = path.join(scratch, "apps/app");
      fs.mkdirSync(path.join(appDir, "public"), { recursive: true });
      fs.writeFileSync(path.join(appDir, "public/inspector-script.js"), "globalThis.__INSPECTOR_SENTINEL__ = true;\n");
      const recorded = createRecorder();
      const exitCode = await runCli({
        argv: ["prepare-vivari", "--app", path.relative(templateRoot, appDir), "--offline", "--json"],
        commands,
        rootDir: templateRoot,
        cwd: templateRoot,
        io: recorded.io,
      });
      expect(exitCode).toBe(0);
      const report = parseJson(recorded.out()) as {
        readonly ok: boolean;
        readonly command: string;
        readonly data: {
          readonly patchedProcessWorker: string | null;
          readonly copiedAssets: readonly string[];
        };
      };
      expect(report.ok).toBe(true);
      expect(report.command).toBe("prepare-vivari");
      expect(report.data.patchedProcessWorker).toMatch(/^process-worker-.*\.js$/);

      const previewSw = fs.readFileSync(path.join(appDir, ".cache/vivari-preview/sw.js"), "utf8");
      expect(previewSw).toContain("__INSPECTOR_SENTINEL__");

      const ideSw = fs.readFileSync(path.join(appDir, "public/sw.js"), "utf8");
      expect(ideSw).toContain("skipWaiting");

      const workerFile = path.join(appDir, ".cache/vivari-assets", report.data.patchedProcessWorker!);
      const workerSource = fs.readFileSync(workerFile, "utf8");
      expect(workerSource).toContain("bolt.vivari.requestBodyShimInstalled");
      expect(workerSource).toContain("class __VivariRequest extends __VVNativeReq");
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  test("prepare-vivari updates an older preview bridge, so each window gives its name and the tab that comes to the front asks for the preview again", async () => {
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "prepare-bridge-test-"));
    try {
      const appDir = path.join(scratch, "apps/app");
      const bridge = path.join(appDir, ".cache/vivari-preview/__vv-bridge.html");
      const write = (name: string, content: string) => {
        fs.mkdirSync(path.dirname(path.join(appDir, name)), { recursive: true });
        fs.writeFileSync(path.join(appDir, name), content);
      };
      write("public/inspector-script.js", "globalThis.__INSPECTOR_SENTINEL__ = true;\n");
      write(".cache/vivari-vendor/.vivari-revision", VIVARI_UPSTREAM_REVISION);
      write(".cache/vivari-vendor/npm-pack.bin", "pack");
      write(".cache/vivari-preview/__vv-preview-boot.html", "boot");
      write(
        ".cache/vivari-preview/__vv-bridge.html",
        `<script>
        var swUrl = params.get("sw") || "/sw.js";
        function toIde(msg) { asked.push(msg.type); told.push(msg); }
        function connect(port) { sw.postMessage({ type: "vv-connect" }, [port]); }
        var announced = false;
        function ready() { announced = true; toIde({ type: "vv-bridge-ready" }); connect({}); }
</script>
`,
      );
      const prepare = () =>
        runCli({
          argv: ["prepare-vivari", "--app", path.relative(templateRoot, appDir), "--offline", "--json"],
          commands,
          rootDir: templateRoot,
          cwd: templateRoot,
          io: createRecorder().io,
        });
      expect(await prepare()).toBe(0);
      const prepared = fs.readFileSync(bridge, "utf8");
      expect(await prepare()).toBe(0);
      expect(fs.readFileSync(bridge, "utf8")).toBe(prepared);

      const asked: string[] = [];
      const page = Object.assign(new EventTarget(), { visibilityState: "visible" });
      const openBridge = () => {
        const told: { readonly type: string; readonly token?: string }[] = [];
        const sandbox: { readonly told: typeof told; ready?: () => void } = { told };
        vm.runInNewContext(prepared.replace(/<\/?script>/g, ""), Object.assign(sandbox, {
          asked,
          document: page,
          params: new URLSearchParams(),
          crypto,
          sw: { postMessage: (message: (typeof told)[number]) => told.push(message) },
        }));
        return sandbox;
      };
      const sandbox = openBridge();
      const turn = (visibilityState: string) => {
        page.visibilityState = visibilityState;
        page.dispatchEvent(new Event("visibilitychange"));
      };
      turn("visible");
      expect(asked).toEqual([]);
      sandbox.ready?.();
      turn("hidden");
      expect(asked).toEqual(["vv-bridge-ready"]);
      turn("visible");
      expect(asked).toEqual(["vv-bridge-ready", "vv-need-connect"]);
      const [ready, connect] = sandbox.told;
      expect([ready?.type, connect?.type]).toEqual(["vv-bridge-ready", "vv-connect"]);
      expect(ready?.token).toMatch(/^[\w-]{36}$/);
      expect(connect?.token).toBe(ready?.token);
      const other = openBridge();
      other.ready?.();
      expect(other.told[0]?.token).not.toBe(ready?.token);
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  test("the prepared runtime reads env files the way Node does, which Vite 8 needs to start", () => {
    const worker = "function installWebGlobals(g) {}\nglobalThis.binding = { isInsideNodeModules: () => false, };\n";
    const sandbox: { binding?: { readonly parseEnv: typeof parseEnv } } = {};
    vm.runInNewContext(patchProcessWorkerSource(worker).content, sandbox);
    const file = [
      "# note", "", "PLAIN=a b # note", 'DOUBLE="one\\ntwo \\$x" # note', `SINGLE='{"a":"b\\n"}'`, "BACK=`it's\nin \"two\" lines`",
      "EMPTY=", "  SPACED = x ", "export SHARED=yes", "PATH_VALUE=C:\\dir\\", "URL=https://a.b/?c=d",
    ].join("\r\n");
    expect({ ...sandbox.binding?.parseEnv(file) }).toEqual({ ...parseEnv(file) });
    expect(() => patchProcessWorkerSource("function installWebGlobals(g) {}")).toThrow("util binding");
  });

  test("doctor-cloud reports Vivari readiness and cloud env booleans without leaking values", async () => {
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "doctor-cloud-test-"));
    try {
      const envFile = path.join(scratch, "prod.env");
      const fakeMaster = "synthetic-master-encryption-value-32chars-minimum";
      const fakeOpenRouter = "sk-or-v1-synthetic-demo-value-never-print";
      fs.writeFileSync(
        envFile,
        [
          `MASTER_ENCRYPTION_KEY=${fakeMaster}`,
          `OPENROUTER_API_KEY=${fakeOpenRouter}`,
          "GOOGLE_CLIENT_ID=synthetic-client-id",
          "GOOGLE_CLIENT_SECRET=synthetic-client-credential",
          "STRIPE_SECRET_KEY=sk_test_synthetic",
          "STRIPE_WEBHOOK_SECRET=whsec_synthetic",
          "STRIPE_PRICE_PRO_MONTHLY=price_pro",
          "STRIPE_PRICE_SCALE_MONTHLY=price_scale",
          "STRIPE_PRICE_TOPUP_1000=price_topup_1000",
          "STRIPE_PRICE_TOPUP_2500=price_topup_2500",
          "STRIPE_PRICE_TOPUP_10000=price_topup_10000",
          "CLOUDFLARE_API_TOKEN=cf_synthetic",
        ].join("\n"),
      );

      const recorded = createRecorder();
      const exitCode = await runCli({
        argv: ["doctor-cloud", "--env-file", envFile, "--json"],
        commands,
        rootDir: templateRoot,
        cwd: templateRoot,
        io: recorded.io,
      });
      expect(exitCode).toBe(0);
      const rawOut = recorded.out();
      expect(rawOut).not.toContain(fakeMaster);
      expect(rawOut).not.toContain(fakeOpenRouter);
      expect(rawOut).not.toContain("sk_test_synthetic");

      const report = parseJson(rawOut) as {
        readonly ok: boolean;
        readonly command: string;
        readonly data: {
          readonly demoReady: boolean;
          readonly vivari: { readonly bugAShimIntact: boolean; readonly previewBridgeReady: boolean };
          readonly env: {
            readonly masterEncryptionKeyStrong: boolean;
            readonly googleOAuth: { readonly ready: boolean };
            readonly cloudAiGateway: { readonly openrouter: boolean; readonly anyConfigured: boolean };
            readonly stripe: { readonly liveReady: boolean };
          };
        };
      };
      expect(report.ok).toBe(true);
      expect(report.command).toBe("doctor-cloud");
      expect(report.data.demoReady).toBe(true);
      expect(report.data.vivari.previewBridgeReady).toBe(true);
      expect(report.data.vivari.bugAShimIntact).toBe(true);
      expect(report.data.env.masterEncryptionKeyStrong).toBe(true);
      expect(report.data.env.googleOAuth.ready).toBe(true);
      expect(report.data.env.cloudAiGateway.openrouter).toBe(true);
      expect(report.data.env.stripe.liveReady).toBe(true);

      const emptyEnvFile = path.join(scratch, "empty.env");
      fs.writeFileSync(emptyEnvFile, "\n");
      const strictRun = createRecorder();
      const strictCode = await runCli({
        argv: ["doctor-cloud", "--env-file", emptyEnvFile, "--strict", "--json"],
        commands,
        rootDir: templateRoot,
        cwd: templateRoot,
        io: strictRun.io,
      });
      expect(strictCode).toBe(1);
      expect(parseJson(strictRun.out())).toMatchObject({ ok: false, command: "doctor-cloud" });
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  });

  // spec/billingQuota.md, "Story: Meter credits safely without overspend"
  test("the product texts at Stripe promise the listed credit and nothing that is switched off", () => {
    for (const item of VIBECEL_STRIPE_CATALOG) {
      const dollars = `US$${(item.unitAmountCents / 100).toFixed(2)}`;
      expect(item.productDescription).toContain(`${dollars} of`);
      expect(item.productDescription).not.toMatch(/BYOK|own key|custom domain|team/i);
    }
  });

  test("setup-stripe supports --dry-run, missing-key guidance, idempotent create/reuse, and 0600 .env updates", async () => {
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "setup-stripe-test-"));
    const products: Array<{
      id: string;
      active: boolean;
      name: string | null;
      description: string | null;
      metadata: Record<string, string>;
    }> = [];
    const prices: Array<{
      id: string;
      active: boolean;
      product: string;
      currency: string;
      unit_amount: number;
      recurring: { interval: string } | null;
      metadata: Record<string, string>;
    }> = [];
    let postProductCount = 0;
    let postPriceCount = 0;
    const expectedKey = "sk_test_synthetic_stripe_key_never_print";

    const server = http.createServer(async (req, res) => {
      if (req.headers.authorization !== `Bearer ${expectedKey}`) {
        res.statusCode = 401;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ error: { message: "Invalid API key" } }));
        return;
      }
      const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
      res.setHeader("content-type", "application/json");
      if (req.method === "GET" && reqUrl.pathname === "/v1/products") {
        res.end(JSON.stringify({ data: products }));
        return;
      }
      if (req.method === "GET" && reqUrl.pathname === "/v1/prices") {
        res.end(JSON.stringify({ data: prices }));
        return;
      }
      const rawBody = await readText(req);
      const form = new URLSearchParams(rawBody);
      if (req.method === "POST" && reqUrl.pathname === "/v1/products") {
        postProductCount += 1;
        const created = {
          id: `prod_mock_${String(postProductCount)}`,
          active: true,
          name: form.get("name"),
          description: form.get("description"),
          metadata: { vibecel_key: form.get("metadata[vibecel_key]") ?? "" },
        };
        products.push(created);
        res.end(JSON.stringify(created));
        return;
      }
      const changed = products.find((item) => reqUrl.pathname === `/v1/products/${item.id}`);
      if (req.method === "POST" && changed) {
        Object.assign(changed, { name: form.get("name"), description: form.get("description") });
        res.end(JSON.stringify(changed));
        return;
      }
      if (req.method === "POST" && reqUrl.pathname === "/v1/prices") {
        postPriceCount += 1;
        const interval = form.get("recurring[interval]");
        const created = {
          id: `price_mock_${String(postPriceCount)}`,
          active: true,
          product: form.get("product") ?? "",
          currency: form.get("currency") ?? "usd",
          unit_amount: Number(form.get("unit_amount") ?? "0"),
          recurring: interval ? { interval } : null,
          metadata: { vibecel_key: form.get("metadata[vibecel_key]") ?? "" },
        };
        prices.push(created);
        res.end(JSON.stringify(created));
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ error: { message: "Not found" } }));
    });

    await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", () => { resolve(); }); });
    const { port } = server.address() as AddressInfo;
    const apiOrigin = `http://127.0.0.1:${String(port)}`;

    try {
      const envPath = path.join(scratch, ".env");
      fs.writeFileSync(
        envPath,
        [
          "# keep this comment",
          "APP_BASE_URL=http://localhost:5173",
          `STRIPE_SECRET_KEY=${expectedKey}`,
          "STRIPE_PRICE_PRO_MONTHLY=",
          "STRIPE_PRICE_SCALE_MONTHLY=",
        ].join("\n"),
        { mode: 0o644 },
      );

      const dryRecorder = createRecorder();
      const dryExit = await runCli({
        argv: ["setup-stripe", "--dry-run", "--env-file", envPath, "--json"],
        commands,
        rootDir: templateRoot,
        cwd: templateRoot,
        io: dryRecorder.io,
      });
      expect(dryExit).toBe(0);
      expect(dryRecorder.out()).not.toContain(expectedKey);
      expect(parseJson(dryRecorder.out())).toMatchObject({
        ok: true,
        command: "setup-stripe",
        data: {
          dryRun: true,
          writtenKeys: [],
        },
      });
      expect(postProductCount).toBe(0);

      const missingEnvPath = path.join(scratch, "missing.env");
      fs.writeFileSync(missingEnvPath, "APP_BASE_URL=http://localhost:5173\n");
      const missingRes = await runSetupStripeWithOptions(
        { flags: { "dry-run": false, "env-file": missingEnvPath }, positionals: [] },
        { rootDir: scratch, cwd: scratch, json: true, io: createRecorder().io },
        { apiOrigin, envOverride: {} },
      );
      expect(missingRes.ok).toBe(false);
      if (!missingRes.ok) {
        expect(missingRes.message).toContain(STRIPE_DASHBOARD_API_KEYS_URL);
      }

      const firstRes = await runSetupStripeWithOptions(
        { flags: { "dry-run": false, "env-file": envPath }, positionals: [] },
        { rootDir: scratch, cwd: scratch, json: true, io: createRecorder().io },
        { apiOrigin, envOverride: {} },
      );
      expect(firstRes.ok).toBe(true);
      expect(JSON.stringify(firstRes)).not.toContain(expectedKey);
      if (firstRes.ok) {
        expect(firstRes.data.items).toHaveLength(5);
        expect(firstRes.data.items.map((item) => item.unitAmountCents)).toEqual([
          2000, 6000, 1000, 2500, 10000,
        ]);
        expect(firstRes.data.items.every((item) => item.productAction === "created")).toBe(true);
        expect(firstRes.data.items.every((item) => item.priceAction === "created")).toBe(true);
      }
      expect(postProductCount).toBe(5);
      expect(postPriceCount).toBe(5);

      const updatedEnv = fs.readFileSync(envPath, "utf8");
      expect(updatedEnv).toContain("# keep this comment");
      expect(updatedEnv).toContain("APP_BASE_URL=http://localhost:5173");
      expect(updatedEnv).toContain("STRIPE_PRICE_PRO_MONTHLY=price_mock_1");
      expect(updatedEnv).toContain("STRIPE_PRICE_SCALE_MONTHLY=price_mock_2");
      expect(updatedEnv).toContain("STRIPE_PRICE_TOPUP_1000=price_mock_3");
      expect(updatedEnv).toContain("STRIPE_PRICE_TOPUP_2500=price_mock_4");
      expect(updatedEnv).toContain("STRIPE_PRICE_TOPUP_10000=price_mock_5");
      expect(fs.statSync(envPath).mode & 0o777).toBe(0o600);

      const secondRes = await runSetupStripeWithOptions(
        { flags: { "dry-run": false, "env-file": envPath }, positionals: [] },
        { rootDir: scratch, cwd: scratch, json: true, io: createRecorder().io },
        { apiOrigin, envOverride: {} },
      );
      expect(secondRes.ok).toBe(true);
      if (secondRes.ok) {
        expect(secondRes.data.items.every((item) => item.productAction === "reused")).toBe(true);
        expect(secondRes.data.items.every((item) => item.priceAction === "reused")).toBe(true);
      }
      expect(postProductCount).toBe(5);
      expect(postPriceCount).toBe(5);

      const scaleProduct = products.find((item) => item.metadata.vibecel_key === "scale_monthly");
      Object.assign(scaleProduct ?? {}, { description: "Old text with a promise that is not kept" });
      const thirdRes = await runSetupStripeWithOptions(
        { flags: { "dry-run": false, "env-file": envPath }, positionals: [] },
        { rootDir: scratch, cwd: scratch, json: true, io: createRecorder().io },
        { apiOrigin, envOverride: {} },
      );
      expect(thirdRes.ok).toBe(true);
      if (thirdRes.ok) {
        expect(thirdRes.data.items.map((item) => item.productAction)).toEqual([
          "reused", "updated", "reused", "reused", "reused",
        ]);
      }
      expect(scaleProduct?.description).toContain("US$60.00 of AI credit every month");
      expect(postPriceCount).toBe(5);

      const helperEnvPath = path.join(scratch, "helper.env");
      fs.writeFileSync(helperEnvPath, "EXISTING=1\nSTRIPE_PRICE_PRO_MONTHLY=old\n", { mode: 0o644 });
      updateEnvFileKeys(helperEnvPath, { STRIPE_PRICE_PRO_MONTHLY: "price_new" });
      expect(fs.readFileSync(helperEnvPath, "utf8")).toBe("EXISTING=1\nSTRIPE_PRICE_PRO_MONTHLY=price_new\n");
      expect(fs.statSync(helperEnvPath).mode & 0o777).toBe(0o600);
    } finally {
      await new Promise<void>((resolve) => { server.close(() => { resolve(); }); });
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  });

  test("doctor-cloud --verify-live probes configured OpenRouter, Stripe, and Cloudflare keys without printing values", async () => {
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "doctor-live-test-"));
    const fakeOrKey = "sk-or-live-probe-never-print";
    const fakeStripeKey = "sk_test_live_probe_never_print";
    const fakeCfToken = "cf_live_probe_never_print";
    let rejectStripe = false;

    const server = http.createServer((req, res) => {
      res.setHeader("content-type", "application/json");
      if (req.url === "/api/v1/models" && req.headers.authorization === `Bearer ${fakeOrKey}`) {
        res.end(JSON.stringify({ data: [] }));
        return;
      }
      if (req.url === "/v1/balance" && !rejectStripe && req.headers.authorization === `Bearer ${fakeStripeKey}`) {
        res.end(JSON.stringify({ object: "balance", available: [] }));
        return;
      }
      if (req.url === "/client/v4/user/tokens/verify" && req.headers.authorization === `Bearer ${fakeCfToken}`) {
        res.end(JSON.stringify({ success: true, result: { status: "active" } }));
        return;
      }
      res.statusCode = 401;
      res.end(JSON.stringify({ success: false, error: { message: "Unauthorized" } }));
    });

    await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", () => { resolve(); }); });
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${String(port)}`;
    const endpoints = {
      openrouterModelsUrl: `${base}/api/v1/models`,
      stripeBalanceUrl: `${base}/v1/balance`,
      cloudflareVerifyUrl: `${base}/client/v4/user/tokens/verify`,
    };

    try {
      const envFile = path.join(scratch, "live.env");
      fs.writeFileSync(
        envFile,
        [
          `OPENROUTER_API_KEY=${fakeOrKey}`,
          `STRIPE_SECRET_KEY=${fakeStripeKey}`,
          `CLOUDFLARE_API_TOKEN=${fakeCfToken}`,
        ].join("\n"),
      );

      const okRes = await runDoctorCloudWithOptions(
        { flags: { "env-file": envFile, strict: false, "verify-live": true }, positionals: [] },
        { rootDir: templateRoot, cwd: templateRoot, json: true, io: createRecorder().io },
        { endpoints },
      );
      const okSerialized = JSON.stringify(okRes);
      expect(okSerialized).not.toContain(fakeOrKey);
      expect(okSerialized).not.toContain(fakeStripeKey);
      expect(okSerialized).not.toContain(fakeCfToken);
      expect(okRes.ok).toBe(true);
      if (okRes.ok) {
        expect(okRes.data.liveChecks).toEqual({
          openrouter: { configured: true, ok: true, status: 200 },
          stripe: { configured: true, ok: true, status: 200 },
          cloudflare: { configured: true, ok: true, status: 200 },
          allConfiguredOk: true,
        });
      }

      rejectStripe = true;
      const failRes = await runDoctorCloudWithOptions(
        { flags: { "env-file": envFile, strict: false, "verify-live": true }, positionals: [] },
        { rootDir: templateRoot, cwd: templateRoot, json: true, io: createRecorder().io },
        { endpoints },
      );
      expect(failRes.ok).toBe(false);
      expect(JSON.stringify(failRes)).not.toContain(fakeStripeKey);
      expect(failRes.data?.liveChecks?.stripe).toEqual({ configured: true, ok: false, status: 401 });
      expect(failRes.data?.liveChecks?.allConfiguredOk).toBe(false);
    } finally {
      await new Promise<void>((resolve) => { server.close(() => { resolve(); }); });
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  });

  test("predeploy-check audits repo parity, fail-closed production safety rails, and candidate env files 100% offline without leaking secrets", async () => {
    const repoOnly = createRecorder();
    const repoExit = await runCli({
      argv: ["predeploy-check", "--json"],
      commands,
      rootDir: templateRoot,
      cwd: templateRoot,
      io: repoOnly.io,
    });
    expect(repoExit).toBe(0);
    expect(parseJson(repoOnly.out())).toMatchObject({
      ok: true,
      command: "predeploy-check",
      data: {
        offlineOnly: true,
        ready: true,
        envFileAudited: null,
        missingFromEnvExample: [],
        trackedSensitiveFiles: [],
      },
    });

    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "predeploy-check-test-"));
    try {
      const safeSecretMaster = "synthetic-prod-master-key-64-chars-never-echo-in-report-output!!";
      const safeSecretOr = "sk-or-v1-synthetic-predeploy-secret-must-never-leak";
      const safeEnvPath = path.join(scratch, "safe.env");
      fs.writeFileSync(
        safeEnvPath,
        [
          "APP_DOMAIN=vibecel.dev",
          "APP_BASE_URL=https://vibecel.dev",
          "ALLOW_DEMO_MODE=false",
          "ALLOW_BYOK_INFERENCE=false",
          "MANAGED_PROVISIONING_ENABLED=false",
          "ENFORCE_NET_INFLOW_POOL=true",
          "GLOBAL_AI_KILL_SWITCH=false",
          "PROJECT_DAILY_SPEND_CAP_CENTS=5000",
          "PROJECT_TOTAL_SPEND_CAP_CENTS=50000",
          "FREE_PLATFORM_STARTER_TURNS_PER_USER=3",
          "FREE_PLATFORM_STARTER_DAILY_CAP=800",
          "FREE_DAILY_TURN_CAP=20",
          "MAX_GLOBAL_CONCURRENT_STREAMS=20",
          "MAX_DO_STORAGE_BYTES=268435456",
          `MASTER_ENCRYPTION_KEY=${safeSecretMaster}`,
          "GOOGLE_CLIENT_ID=synthetic-google-id",
          "GOOGLE_CLIENT_SECRET=synthetic-google-secret",
          "GOOGLE_REDIRECT_URI=https://vibecel.dev/api/auth/google/callback",
          `OPENROUTER_API_KEY=${safeSecretOr}`,
          "STRIPE_SECRET_KEY=sk_test_synthetic_never_leak",
          "STRIPE_WEBHOOK_SECRET=whsec_synthetic_never_leak",
          "STRIPE_PRICE_PRO_MONTHLY=price_pro",
          "STRIPE_PRICE_SCALE_MONTHLY=price_scale",
          "STRIPE_PRICE_TOPUP_1000=price_1000",
          "STRIPE_PRICE_TOPUP_2500=price_2500",
          "STRIPE_PRICE_TOPUP_10000=price_10000",
        ].join("\n"),
      );

      const safeRun = createRecorder();
      const safeExit = await runCli({
        argv: ["predeploy-check", "--env-file", safeEnvPath, "--strict", "--json"],
        commands,
        rootDir: templateRoot,
        cwd: templateRoot,
        io: safeRun.io,
      });
      const safeOut = safeRun.out();
      expect(safeOut).not.toContain(safeSecretMaster);
      expect(safeOut).not.toContain(safeSecretOr);
      expect(safeOut).not.toContain("sk_test_synthetic_never_leak");
      expect(safeOut).not.toContain("whsec_synthetic_never_leak");
      expect(safeExit).toBe(0);
      expect(parseJson(safeOut)).toMatchObject({
        ok: true,
        command: "predeploy-check",
        data: {
          offlineOnly: true,
          ready: true,
          strictReady: true,
        },
      });

      const unsafeEnvPath = path.join(scratch, "unsafe.env");
      fs.writeFileSync(
        unsafeEnvPath,
        [
          "APP_DOMAIN=http://localhost:5173",
          "APP_BASE_URL=http://localhost:5173",
          "ALLOW_DEMO_MODE=true",
          "ENFORCE_NET_INFLOW_POOL=false",
          "GLOBAL_AI_KILL_SWITCH=true",
          "PROJECT_DAILY_SPEND_CAP_CENTS=not-a-number",
          "FREE_DAILY_TURN_CAP=0",
          "MASTER_ENCRYPTION_KEY=bolt-vivari-cloud-local-dev-master-key-v1",
          "GOOGLE_REDIRECT_URI=https://other.example.com/api/auth/google/callback",
        ].join("\n"),
      );

      const unsafeRun = createRecorder();
      const unsafeExit = await runCli({
        argv: ["predeploy-check", "--env-file", unsafeEnvPath, "--json"],
        commands,
        rootDir: templateRoot,
        cwd: templateRoot,
        io: unsafeRun.io,
      });
      expect(unsafeExit).toBe(1);
      const unsafeParsed = parseJson(unsafeRun.out()) as {
        readonly ok: boolean;
        readonly data: {
          readonly ready: boolean;
          readonly checks: readonly { readonly id: string; readonly status: string }[];
        };
      };
      expect(unsafeParsed.ok).toBe(false);
      expect(unsafeParsed.data.ready).toBe(false);
      const byId = new Map(unsafeParsed.data.checks.map((item) => [item.id, item.status]));
      expect(byId.get("prod-master-encryption-key")).toBe("fail");
      expect(byId.get("prod-demo-mode-disabled")).toBe("fail");
      expect(byId.get("prod-net-inflow-pool")).toBe("fail");
      expect(byId.get("prod-kill-switch")).toBe("warn");
      expect(byId.get("prod-spend-caps")).toBe("fail");
      expect(byId.get("prod-numeric-limits")).toBe("fail");
      expect(byId.get("prod-urls-and-domain")).toBe("fail");

      const warnAudit = auditProductionEnvConfig({
        MASTER_ENCRYPTION_KEY: safeSecretMaster,
        APP_DOMAIN: "vibecel.dev",
        APP_BASE_URL: "https://vibecel.dev",
        MANAGED_PROVISIONING_ENABLED: "true",
      });
      expect(warnAudit.find((c) => c.id === "prod-opt-in-flags")?.status).toBe("warn");
      expect(warnAudit.find((c) => c.id === "prod-spend-caps")?.status).toBe("warn");
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  });
});
