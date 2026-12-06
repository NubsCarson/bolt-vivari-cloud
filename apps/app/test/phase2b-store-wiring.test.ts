// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import type {
  AuthMeResponse,
  CloudConnectionSummary,
  GitHubPushWorkspaceResult,
  VivariSelectedElement,
  Workspace,
} from "@repo/contracts";
import {
  createPlatformApiClient,
  type GitHubPushInput,
  type PlatformApiClient,
} from "../src/api/client.ts";
import { createPlatformStore } from "../src/state/platform-store.ts";
import {
  createTestStudioController,
  type VivariStudioController,
} from "../src/vivari/bridge.ts";

function makeWorkspace(id: string, title: string): Workspace {
  return {
    id,
    userId: "usr-p2b",
    orgId: null,
    title,
    mode: "studio",
    templateId: null,
    runtimeAdapter: "platform_gateway",
    cloudAdapter: "supabase_vercel",
    previewStatus: "ready",
    lastSnapshotId: null,
    createdAt: 1700000000000,
    updatedAt: 1700000000000,
  };
}

function makeAuth(): AuthMeResponse {
  return {
    authenticated: true,
    user: {
      id: "usr-p2b",
      googleSub: "sub-p2b",
      email: "builder@vibecel.dev",
      name: "Builder",
      avatarUrl: null,
      isDemo: false,
      createdAt: 1700000000000,
      updatedAt: 1700000000000,
    },
    scopes: ["openid", "email", "profile"],
    hasContextScopes: false,
    isDemo: false,
    billing: null,
  };
}

function makePhase2bMockApi(options?: {
  readonly initialGitHubConnected?: boolean;
  readonly onPush?: (input: GitHubPushInput) => void;
}) {
  const base = createPlatformApiClient();
  const workspaces = new Map<string, Workspace>([
    ["ws-1", makeWorkspace("ws-1", "Original Cockpit")],
    ["ws-2", makeWorkspace("ws-2", "Secondary Tool")],
  ]);
  const snapshots = new Map<string, Readonly<Record<string, string>>>([
    [
      "ws-1",
      {
        "package.json": JSON.stringify({ name: "cockpit", scripts: { dev: "vite" } }),
        "src/App.tsx": "export function App() { return <h1>Cockpit</h1>; }\n",
      },
    ],
    [
      "ws-2",
      {
        "src/App.tsx": "export function App() { return <h1>Secondary</h1>; }\n",
      },
    ],
  ]);
  let githubConn: CloudConnectionSummary | null = options?.initialGitHubConnected
    ? {
        id: "conn-gh-1",
        provider: "github",
        accountLabel: "@octo-builder",
        connected: true,
        metadata: { mode: "live", login: "octo-builder" },
        createdAt: 1700000000000,
      }
    : null;

  const api: PlatformApiClient = {
    ...base,
    getHealth: () => Promise.resolve({ ok: true, demoMode: false, allowDemoMode: false }),
    getAuthMe: () => Promise.resolve(makeAuth()),
    getContextProfile: () =>
      Promise.resolve({ connected: false, sourceMode: null, profile: null, suggestions: [] }),
    listWorkspaces: () => Promise.resolve([...workspaces.values()]),
    getWorkspace: (id) => {
      const ws = workspaces.get(id);
      if (!ws) return Promise.reject(new Error("Workspace not found"));
      return Promise.resolve({ workspace: ws, messages: [], latestSnapshot: null });
    },
    getLatestSnapshot: (id) => {
      const files = snapshots.get(id);
      return Promise.resolve(files ? { files } : null);
    },
    listSnapshots: (id) => Promise.resolve({ workspaceId: id, snapshots: [] }),
    saveSnapshot: (id, payload) => {
      snapshots.set(id, payload.files);
      return Promise.resolve({
        id: "snap-1",
        workspaceId: id,
        manifest: {},
        archiveBlobKey: "inline:snap-1",
        fileCount: Object.keys(payload.files).length,
        createdAt: Date.now(),
      });
    },
    renameWorkspace: (id, title) => {
      const current = workspaces.get(id);
      if (!current) return Promise.reject(new Error("Workspace not found"));
      const next = { ...current, title, updatedAt: Date.now() };
      workspaces.set(id, next);
      return Promise.resolve(next);
    },
    duplicateWorkspace: (id) => {
      const current = workspaces.get(id);
      if (!current) return Promise.reject(new Error("Workspace not found"));
      const copyId = `${id}-copy`;
      const copy = makeWorkspace(copyId, `${current.title} (Copy)`);
      workspaces.set(copyId, copy);
      const files = snapshots.get(id);
      if (files) snapshots.set(copyId, { ...files });
      return Promise.resolve(copy);
    },
    deleteWorkspace: (id) => {
      workspaces.delete(id);
      snapshots.delete(id);
      return Promise.resolve();
    },
    getBillingSummary: () => Promise.reject(new Error("skip")),
    getByokStatus: () => Promise.resolve({ providers: [], byokAllowed: false }),
    getVibeCloudStatus: () => Promise.reject(new Error("skip")),
    getVibeCloudBackendOverview: () => Promise.resolve({ provisioned: false, backend: null, overview: null }),
    listSupabaseProjects: () => Promise.resolve([]),
    getCloudStatus: () =>
      Promise.resolve({
        connections: githubConn ? [githubConn] : [],
        demoMode: false,
        providers: {
          github: {
            connected: Boolean(githubConn),
            mode: githubConn ? "live" : "disconnected",
            accountLabel: githubConn?.accountLabel ?? null,
            login: githubConn ? "octo-builder" : null,
            htmlUrl: githubConn ? "https://github.com/octo-builder" : null,
          },
        },
      }),
    connectGitHub: (token) => {
      if (token === "bad-token") {
        return Promise.reject(new Error("Invalid GitHub token"));
      }
      const nextConn: CloudConnectionSummary = {
        id: "conn-gh-live",
        provider: "github",
        accountLabel: "@octo-builder",
        connected: true,
        metadata: { mode: "live", login: "octo-builder" },
        createdAt: Date.now(),
      };
      githubConn = nextConn;
      return Promise.resolve(nextConn);
    },
    disconnectGitHub: () => {
      githubConn = null;
      return Promise.resolve();
    },
    pushToGitHub: (input) => {
      options?.onPush?.(input);
      const result: GitHubPushWorkspaceResult = {
        repoFullName: `octo-builder/${input.repoName}`,
        repoUrl: `https://github.com/octo-builder/${input.repoName}`,
        branch: input.branch ?? "main",
        filesPushed: Object.keys(input.files ?? {}).length,
        created: true,
        skippedFiles: [],
        lastCommitSha: "abc123def456",
      };
      return Promise.resolve(result);
    },
  };

  return api;
}

describe("Phase 2B Store & Client Wiring", () => {
  afterEach(() => {
    window.history.replaceState({}, "", "/");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("wires HTTP endpoints and wire schemas in createPlatformApiClient", async () => {
    const calls: { readonly url: string; readonly method: string; readonly body: unknown }[] = [];
    const mockFetch: typeof fetch = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
      calls.push({ url, method, body });

      if (url === "/api/workspaces/ws-1" && method === "PATCH") {
        return Promise.resolve(new Response(JSON.stringify({ workspace: makeWorkspace("ws-1", "Renamed App") })));
      }
      if (url === "/api/workspaces/ws-1/duplicate" && method === "POST") {
        return Promise.resolve(
          new Response(JSON.stringify({ workspace: makeWorkspace("ws-1-copy", "Renamed App (Copy)") }), {
            status: 201,
          }),
        );
      }
      if (url === "/api/cloud/github/connect" && method === "POST") {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              connection: {
                id: "conn-1",
                provider: "github",
                accountLabel: "@nubs",
                metadata: {},
                createdAt: 1,
                updatedAt: 1,
              },
            }),
          ),
        );
      }
      if (url === "/api/cloud/github/push" && method === "POST") {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              repoFullName: "nubs/my-app",
              repoUrl: "https://github.com/nubs/my-app",
              branch: "main",
              filesPushed: 2,
              created: true,
              skippedFiles: [],
              lastCommitSha: "sha-99",
            }),
            { status: 201 },
          ),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({ ok: true })));
    };

    const client = createPlatformApiClient(mockFetch);
    const renamed = await client.renameWorkspace?.("ws-1", "Renamed App");
    expect(renamed?.title).toBe("Renamed App");

    const dup = await client.duplicateWorkspace?.("ws-1");
    expect(dup?.id).toBe("ws-1-copy");

    const conn = await client.connectGitHub?.("ghp_test_token");
    expect(conn?.accountLabel).toBe("@nubs");

    const pushed = await client.pushToGitHub?.({
      workspaceId: "ws-1",
      repoName: "my-app",
      isPrivate: true,
      description: "Shipped from vibecel",
      commitMessage: "feat: initial",
      files: { "src/App.tsx": "export const App = () => null;" },
    });
    expect(pushed?.repoFullName).toBe("nubs/my-app");

    await client.disconnectGitHub?.();

    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "PATCH /api/workspaces/ws-1",
      "POST /api/workspaces/ws-1/duplicate",
      "POST /api/cloud/github/connect",
      "POST /api/cloud/github/push",
      "POST /api/cloud/github/disconnect",
    ]);
    expect(calls[3]?.body).toEqual({
      workspaceId: "ws-1",
      repoName: "my-app",
      private: true,
      description: "Shipped from vibecel",
      commitMessage: "feat: initial",
      files: { "src/App.tsx": "export const App = () => null;" },
    });
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("handles renameWorkspace, duplicateWorkspace, deleteWorkspace, and strict file path validation", async () => {
    const api = makePhase2bMockApi();
    const store = createPlatformStore(api, {
      autoHydrate: false,
      controllerFactory: () => createTestStudioController(),
    });
    await store.hydrate();
    await store.openWorkspace("ws-1");

    await store.renameWorkspace("ws-1", "Invoice Pro");
    expect(store.getSnapshot().activeWorkspace?.title).toBe("Invoice Pro");
    expect(store.getSnapshot().workspaces.find((w) => w.id === "ws-1")?.title).toBe("Invoice Pro");

    await store.duplicateWorkspace("ws-1");
    expect(store.getSnapshot().activeWorkspace?.id).toBe("ws-1-copy");
    expect(store.getSnapshot().activeWorkspace?.title).toBe("Invoice Pro (Copy)");
    expect(store.getSnapshot().workspaces[0]?.id).toBe("ws-1-copy");

    await store.createFile("__proto__/pollute.ts", "bad");
    expect(store.getSnapshot().urgentAlert).toContain("valid relative file path");
    await store.createFile("src/bad\0null.ts", "bad");
    expect(store.getSnapshot().urgentAlert).toContain("valid relative file path");
    await store.createFile("C:\\evil.ts", "bad");
    expect(store.getSnapshot().urgentAlert).toContain("valid relative file path");

    await store.deleteWorkspace("ws-2");
    expect(store.getSnapshot().workspaces.some((w) => w.id === "ws-2")).toBe(false);
    expect(store.getSnapshot().route.kind).toBe("studio");

    await store.deleteWorkspace("ws-1-copy");
    expect(store.getSnapshot().workspaces.some((w) => w.id === "ws-1-copy")).toBe(false);
    expect(store.getSnapshot().activeWorkspace).toBeNull();
    expect(store.getSnapshot().route.kind).toBe("home");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("handles connectGitHub, pushToGitHub with active files, and disconnectGitHub", async () => {
    const pushedPayloads: GitHubPushInput[] = [];
    const api = makePhase2bMockApi({
      onPush: (input) => {
        pushedPayloads.push(input);
      },
    });
    const store = createPlatformStore(api, {
      autoHydrate: false,
      controllerFactory: () => createTestStudioController(),
    });
    await store.hydrate();
    await store.openWorkspace("ws-1");

    expect(store.getSnapshot().cloud.github.connected).toBe(false);

    await store.connectGitHub("ghp_live_token");
    expect(store.getSnapshot().cloud.github.connected).toBe(true);
    expect(store.getSnapshot().cloud.github.accountLabel).toBe("@octo-builder");

    await store.pushToGitHub({
      repoName: "cockpit-repo",
      isPrivate: true,
      description: "Live push",
      commitMessage: "Initial commit",
    });
    const pushedPayload = pushedPayloads[0];
    expect(pushedPayload?.workspaceId).toBe("ws-1");
    expect(pushedPayload?.isPrivate).toBe(true);
    expect(Object.keys(pushedPayload?.files ?? {})).toContain("src/App.tsx");
    expect(store.getSnapshot().cloud.github.lastPush).toMatchObject({
      repoFullName: "octo-builder/cockpit-repo",
      repoUrl: "https://github.com/octo-builder/cockpit-repo",
      filesPushed: 2,
    });

    await store.disconnectGitHub();
    expect(store.getSnapshot().cloud.github.connected).toBe(false);
    expect(store.getSnapshot().cloud.github.accountLabel).toBeNull();
    expect(store.getSnapshot().cloud.github.lastPush).toBeNull();
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  it("wires toggleInspectorMode, controller element selection, and clearSelectedElement", async () => {
    const selectionListeners: ((element: VivariSelectedElement) => void)[] = [];
    const inspectorCalls: boolean[] = [];

    const controllerFactory = (): VivariStudioController => {
      const inner = createTestStudioController();
      return {
        ...inner,
        setInspectorMode: (enabled) => {
          inspectorCalls.push(enabled);
          inner.setInspectorMode?.(enabled);
        },
        onElementSelected: (listener) => {
          selectionListeners.push(listener);
          return () => {
            const idx = selectionListeners.indexOf(listener);
            if (idx >= 0) selectionListeners.splice(idx, 1);
          };
        },
      };
    };

    const api = makePhase2bMockApi();
    const store = createPlatformStore(api, { autoHydrate: false, controllerFactory });
    await store.hydrate();
    await store.openWorkspace("ws-1");

    expect(store.getSnapshot().inspectorEnabled).toBe(false);
    expect(store.getSnapshot().selectedElement).toBeNull();

    store.toggleInspectorMode();
    expect(store.getSnapshot().inspectorEnabled).toBe(true);
    expect(inspectorCalls).toEqual([true]);

    const selected: VivariSelectedElement = {
      tagName: "h1",
      id: "hero-title",
      className: "title",
      selector: "main > h1#hero-title",
      textSnippet: "Cockpit",
      outerHtmlSnippet: '<h1 id="hero-title" class="title">Cockpit</h1>',
    };
    for (const listener of selectionListeners) {
      listener(selected);
    }
    expect(store.getSnapshot().inspectorEnabled).toBe(false);
    expect(store.getSnapshot().selectedElement).toEqual(selected);

    store.clearSelectedElement();
    expect(store.getSnapshot().selectedElement).toBeNull();
  });
});
