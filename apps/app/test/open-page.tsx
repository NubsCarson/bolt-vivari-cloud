import type {
  ChatMessage,
  CreateCheckpointRequest,
  CreateWorkspaceInput,
  Workspace,
  WorkspaceSnapshot,
  WorkspaceSnapshotPayload,
  WorkspaceSnapshotSummary,
  WorkspaceSseEvent,
} from "@repo/contracts";
import { createVivariStudioController } from "@repo/vivari-studio";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createPlatformApiClient } from "../src/api/client.ts";
import { PlatformApp } from "../src/PlatformApp.tsx";
import { createPlatformStore, type PlatformStore } from "../src/state/platform-store.ts";
import { SAVE_DURING_ANSWER_MS, SAVE_PAUSE_MS, SAVE_RETRY_MS } from "../src/state/project-saves.ts";

type Files = Readonly<Record<string, string>>;
type SandboxOptions = NonNullable<Parameters<typeof createVivariStudioController>[0]>;
type Sandbox = Awaited<ReturnType<NonNullable<SandboxOptions["bootRuntime"]>>>;

interface RunningCommand {
  readonly command: string;
  readonly finish: (exitCode: number) => void;
  readonly exit: Promise<number>;
}

export interface TestProject {
  readonly id: string;
  readonly title: string;
  readonly files: Files;
  readonly messages?: readonly ChatMessage[];
  readonly versions?: readonly string[];
  readonly newest?: Pick<WorkspaceSnapshot, "id" | "handEdit" | "label">;
}

export interface SentRequest {
  readonly path: string;
  readonly method: string;
  readonly body: string;
  readonly keepalive: boolean;
  readonly signal: AbortSignal | null;
}

export interface TestService {
  readonly projects: ReadonlyMap<string, TestProject & ServedProject>;
  reply: ((request: SentRequest) => Promise<Response | null> | null) | null;
}

interface ServedProject {
  files: Files;
  messages: readonly ChatMessage[];
  newest?: Pick<WorkspaceSnapshot, "id" | "handEdit" | "label">;
}

export interface TestFolder {
  readonly files: Map<string, string>;
  booting: Promise<void>;
  mounting: Promise<void>;
  refusedCommand: string | null;
}

export interface OpenPage {
  readonly container: HTMLElement;
  readonly store: PlatformStore;
  readonly requests: readonly SentRequest[];
  readonly service: TestService;
  readonly folder: Map<string, string>;
  readonly sandbox: TestFolder;
  readonly commands: readonly RunningCommand[];
  readonly serverReady: (url?: string) => void;
  readonly closePort: () => void;
  readonly answer: (...events: readonly WorkspaceSseEvent[]) => Promise<void>;
}

interface Pause {
  left: number;
  readonly end: AbortController;
}

const opened: Root[] = [];
const pauses = new Set<Pause>();
const startTimeout = AbortSignal.timeout.bind(AbortSignal);
const environment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };

export const APP_FILES: Files = {
  "package.json": JSON.stringify({ name: "shop", scripts: { dev: "vite" } }),
  "src/App.tsx": "export const App = () => <h1>Shop</h1>;",
  "src/styles.css": "h1 { color: red; }",
};

export function message(id: string, role: "user" | "assistant", text: string, snapshotId?: string): ChatMessage {
  return {
    id,
    workspaceId: "ws-1",
    role,
    content: { text, ...(snapshotId ? { snapshotId } : {}) },
    modelId: null,
    lane: null,
    inputTokens: 0,
    outputTokens: 0,
    costMicroUsd: 0,
    creditsCharged: 0,
    createdAt: 1,
  };
}

function workspace(id: string, title: string, mode: Workspace["mode"] = "studio"): Workspace {
  return {
    id,
    userId: "u-1",
    orgId: null,
    title,
    mode,
    templateId: null,
    runtimeAdapter: "platform_gateway",
    cloudAdapter: "supabase_vercel",
    previewStatus: "ready",
    lastSnapshotId: null,
    createdAt: 1,
    updatedAt: 1,
  };
}

function versions(project: TestProject): readonly WorkspaceSnapshotSummary[] {
  return (project.versions ?? []).map((id, index) => ({
    id,
    workspaceId: project.id,
    version: index + 1,
    label: id,
    fileCount: 1,
    createdAt: 1,
    isLatest: index === 0,
  }));
}

function createSandbox() {
  const files = new Map<string, string>();
  const folders = new Set<string>();
  const write = (path: string, text: string): void => {
    const parents = path.split("/").slice(0, -1).map((_, index, names) => names.slice(0, index + 1).join("/"));
    if (folders.has(path)) throw new Error("EISDIR");
    if (parents.some((parent) => files.has(parent))) throw new Error("ENOTDIR");
    for (const parent of parents) folders.add(parent);
    files.set(path, text);
  };
  const state: TestFolder = { files, booting: Promise.resolve(), mounting: Promise.resolve(), refusedCommand: null };
  const commands: RunningCommand[] = [];
  let onReady: ((port: number, url: string) => void) | null = null;
  let onClose: ((port: number) => void) | null = null;
  const mount = (tree: Parameters<Sandbox["mount"]>[0], prefix: string): void => {
    for (const [name, entry] of Object.entries(tree)) {
      if ("directory" in entry) mount(entry.directory, `${prefix}${name}/`);
      else write(`${prefix}${name}`, String(entry.file.contents));
    }
  };
  const sandbox: Sandbox = {
    workdir: "/home/project",
    previewOrigin: "http://localhost:1",
    readFile: (path) => Promise.resolve(files.get(path) ?? ""),
    writeFile: (path, content) => Promise.resolve().then(() => write(path, String(content))),
    mkdir: () => Promise.resolve(),
    rm: (path) => Promise.resolve(void files.delete(path)),
    readdir: () => Promise.resolve([...files.keys()]),
    mount: (tree) => state.mounting.then(() => mount(tree, "")),
    exportFiles: () =>
      Promise.resolve({
        files: [...files].map(([path, text]) => ({ path, contents: new TextEncoder().encode(text) })),
        truncated: false,
      }),
    snapshot: () => Promise.resolve(new Uint8Array()),
    restore: () => Promise.resolve(),
    spawn: (_shell, args, options) => {
      if (state.refusedCommand !== null && args?.[1] === state.refusedCommand) {
        return Promise.reject(new Error("The browser is out of memory."));
      }
      const exit = Promise.withResolvers<number>();
      options?.signal?.addEventListener("abort", () => exit.resolve(143));
      commands.push({ command: args?.[1] ?? "", finish: exit.resolve, exit: exit.promise });
      return Promise.resolve({
        output: new ReadableStream<string>({ start: (output) => output.close() }),
        input: new WritableStream<string>(),
        exit: exit.promise,
        kill: () => exit.resolve(143),
      });
    },
    attachPreview: () => () => undefined,
    onServerReady: (listener) => {
      onReady = listener;
      return () => undefined;
    },
    onPortClose: (listener) => {
      onClose = listener;
      return () => undefined;
    },
    onFsChange: () => () => undefined,
    teardown: () => undefined,
  };
  return { sandbox, state, commands, serverReady: (url = "about:blank") => onReady?.(5173, url), closePort: () => onClose?.(5173) };
}

export async function openPage(options: {
  readonly projects?: readonly TestProject[];
  readonly tier?: "free" | "pro";
  readonly open?: string;
  readonly reply?: TestService["reply"];
  readonly loadsItself?: boolean;
}): Promise<OpenPage> {
  environment.IS_REACT_ACT_ENVIRONMENT = true;
  AbortSignal.timeout = (ms) => {
    if (![SAVE_DURING_ANSWER_MS, SAVE_PAUSE_MS, SAVE_RETRY_MS].includes(ms)) return startTimeout(ms);
    const pause = { left: ms, end: new AbortController() };
    pauses.add(pause);
    return pause.end.signal;
  };
  const projects = new Map<string, TestProject & ServedProject>(
    (options.projects ?? []).map((project) => [project.id, { messages: [], ...project }]),
  );
  const requests: SentRequest[] = [];
  const service: TestService = { projects, reply: options.reply ?? null };
  const { sandbox, state, commands, serverReady, closePort } = createSandbox();
  let chat: ReadableStreamDefaultController<Uint8Array> | null = null;

  const respond = (path: string, body: string, init: RequestInit | undefined): Response => {
    if (path === "/api/auth/me") {
      return Response.json({
        authenticated: true,
        user: { id: "u-1", name: "Sam Stranger", email: "sam@example.test", avatarUrl: null },
        scopes: [],
        hasContextScopes: false,
        isDemo: false,
        billing: {
          tier: options.tier ?? "pro",
          availableBalanceCents: 0,
          paidEntitlementActive: options.tier !== "free",
          paidAiActive: options.tier !== "free",
        },
        freeStarter: { enabled: true, dailyLimit: 3, usedToday: 0, remainingToday: 3, globalExhausted: false },
      });
    }
    if (path === "/api/health") return Response.json({ ok: true, allowDemoMode: false, freePlatformStarterEnabled: true });
    if (path === "/api/workspaces" && init?.method === "POST") {
      const { mode = "chat", seedPrompt, title = "New" } = JSON.parse(body) as CreateWorkspaceInput;
      projects.set("ws-new", { id: "ws-new", title, files: {}, messages: seedPrompt ? [message("seed", "user", seedPrompt)] : [] });
      return Response.json(workspace("ws-new", title, mode));
    }
    if (path === "/api/workspaces") {
      return Response.json([...projects.values()].map(({ id, title }) => workspace(id, title)));
    }
    if (path.endsWith("/repair") || path.endsWith("/chat")) {
      const asked = projects.get(path.split("/")[3] ?? "");
      const { prompt } = JSON.parse(body) as { readonly prompt?: string };
      if (prompt && asked && asked.messages.at(-1)?.content.text !== prompt) {
        asked.messages = [...asked.messages, message(`saved-${String(requests.length)}`, "user", prompt)];
      }
      const stream = new ReadableStream<Uint8Array>({
        start: (answer) => {
          chat = answer;
          init?.signal?.addEventListener("abort", () => answer.error(new DOMException("Stopped", "AbortError")));
        },
      });
      return new Response(stream);
    }
    const [, id = "", rest = ""] = /^\/api\/workspaces\/([^/]+)(.*)$/.exec(path) ?? [];
    const project = projects.get(id);
    if (!project) return Response.json({ error: "Not part of this test" }, { status: 404 });
    if (rest === "") {
      return Response.json({ workspace: workspace(id, project.title), messages: project.messages, latestSnapshot: null });
    }
    if (rest === "/snapshots" && init?.method === "POST") {
      const { deletedPaths = [], files, handEdit, onlyChanges } = JSON.parse(body) as WorkspaceSnapshotPayload;
      const kept = Object.entries(onlyChanges ? project.files : {}).filter(([name]) => !deletedPaths.includes(name));
      project.files = { ...Object.fromEntries(kept), ...files };
      const saved = { id: handEdit ? "by-hand" : `saved-${String(requests.length)}`, workspaceId: id, manifest: {} };
      project.newest = { id: saved.id, handEdit: handEdit === true };
      return Response.json({ snapshot: { ...saved, archiveBlobKey: "", fileCount: 1, createdAt: 1 } }, { status: 201 });
    }
    if (rest === "/snapshots/latest") return Response.json({ snapshot: project.newest ?? null, files: project.files });
    if (rest === "/checkpoints") {
      const { label = "Checkpoint" } = JSON.parse(body) as CreateCheckpointRequest;
      return Response.json({
        snapshot: { id: "named", workspaceId: id, version: 9, label, fileCount: 1, createdAt: 1, isLatest: true },
      });
    }
    if (rest === "/snapshots") return Response.json({ workspaceId: id, snapshots: versions(project) });
    return Response.json({ error: "Not part of this test" }, { status: 404 });
  };

  const store = createPlatformStore(
    createPlatformApiClient((input, init) => {
      const path = input instanceof Request ? input.url : input.toString();
      const body = typeof init?.body === "string" ? init.body : "";
      const { keepalive = false, method = "GET", signal = null } = init ?? {};
      const request = { path, method, body, keepalive, signal };
      requests.push(request);
      const reply = service.reply?.(request);
      return reply ? reply.then((response) => response ?? respond(path, body, init)) : Promise.resolve(respond(path, body, init));
    }),
    {
      autoHydrate: options.loadsItself === true,
      controllerFactory: () => createVivariStudioController({ bootRuntime: () => state.booting.then(() => sandbox) }),
    },
  );
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  opened.push(root);
  await act(async () => {
    root.render(<PlatformApp store={store} />);
    if (!options.loadsItself) void store.hydrate();
    await settle();
  });
  if (options.open) await openProject(store, options.open);

  return {
    container,
    store,
    requests,
    service,
    folder: state.files,
    sandbox: state,
    commands,
    serverReady,
    closePort,
    answer: (...events) =>
      act(async () => {
        for (const event of events) {
          chat?.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
          if (event.type === "done") chat?.close();
        }
        await settle();
      }),
  };
}

function nextTask(): Promise<void> {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(null);
  });
}

export function passTime(ms: number): void {
  for (const pause of [...pauses]) {
    pause.left -= ms;
    if (pause.left > 0) continue;
    pauses.delete(pause);
    pause.end.abort();
  }
}

export async function settle(ms = SAVE_PAUSE_MS): Promise<void> {
  for (let turn = 0; turn < 20; turn += 1) await nextTask();
  passTime(ms);
  for (let turn = 0; turn < 20; turn += 1) await nextTask();
}

export async function openProject(store: PlatformStore, id: string): Promise<void> {
  await act(async () => {
    void store.openWorkspace(id);
    await settle();
  });
}

async function leavePages(): Promise<void> {
  for (const root of opened.splice(0)) await act(() => Promise.resolve(root.unmount()));
  pauses.clear();
  AbortSignal.timeout = startTimeout;
  document.body.replaceChildren();
}

export async function reloadPage(page: OpenPage, options: Parameters<typeof openPage>[0] = {}): Promise<OpenPage> {
  window.dispatchEvent(new Event("pagehide"));
  await leavePages();
  return openPage({ projects: [...page.service.projects.values()], ...options });
}

export async function closePages(): Promise<void> {
  await leavePages();
  localStorage.clear();
  sessionStorage.clear();
  history.replaceState({}, "", "/");
}
