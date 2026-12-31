// spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
import { expect, test } from "vitest";
import { createApiApp } from "../apps/api/src/app.ts";
import { createSessionToken, hashSessionToken, SESSION_COOKIE_LOCAL } from "../apps/api/src/middleware/index.ts";
import { createPlatformApiClient } from "../apps/app/src/api/client.ts";
import type { PuterSdkClient } from "../apps/app/src/lib/puter-ai.ts";
import { createPlatformStore } from "../apps/app/src/state/platform-store.ts";
import { createTestStudioController } from "../apps/app/src/vivari/bridge.ts";
import { createNodeSqliteDbStore } from "../packages/db/src/index.ts";

const ORIGIN = "http://127.0.0.1:4325";
const PIXEL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=";

const LONG_PROMPT = `Build me a tracker for my bike shop. ${"Each repair has a customer, a price and a day it is ready. ".repeat(200)}`.trim();

function openBrowser() {
  const db = createNodeSqliteDbStore(":memory:");
  const app = createApiApp({
    db,
    env: { APP_BASE_URL: ORIGIN, MASTER_ENCRYPTION_KEY: "first-project-test-master-key-32", OPENROUTER_API_KEY: "sk-or-v1-fixture" },
    fetchImpl: () => Promise.reject(new Error("This test calls no outside service")),
  });
  let cookie = "";
  const browserFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const headers = new Headers(init?.headers);
    headers.set("cookie", cookie);
    headers.set("sec-fetch-site", "same-origin");
    const path = input instanceof Request ? input.url : String(input);
    const response = await app.handle(
      new Request(new URL(path, ORIGIN), { method: init?.method, body: init?.body, headers }),
    );
    cookie = response.headers.getSetCookie()[0]?.split(";")[0] ?? cookie;
    return response;
  };
  const visit = (puterSdk?: PuterSdkClient) =>
    createPlatformStore(createPlatformApiClient(browserFetch), {
      autoHydrate: false,
      controllerFactory: createTestStudioController,
      ...(puterSdk ? { puterSdk } : {}),
    });
  const reopen = async (project: string, puterSdk?: PuterSdkClient) => {
    const store = visit(puterSdk);
    await store.hydrate();
    await store.openWorkspace(project);
    return store;
  };
  const signIn = () => {
    const user = app.repos.users.upsertGoogleUser({ googleSub: "sam", email: "sam@example.test", name: "Sam", avatarUrl: null });
    const token = createSessionToken();
    app.repos.sessions.create({ id: hashSessionToken(token), userId: user.id, expiresAt: Date.now() + 60_000, ipHash: null });
    cookie = `${SESSION_COOKIE_LOCAL}=${encodeURIComponent(token)}`;
  };
  return { app, visit, reopen, signIn, close: () => db.close() };
}

function puterStandIn(chat: () => Promise<unknown>): PuterSdkClient {
  return {
    auth: {
      isSignedIn: () => true,
      getUser: () => Promise.resolve({ username: "sam" }),
      signIn: () => Promise.resolve({ success: true }),
      signOut: () => undefined,
    },
    ai: { chat },
  };
}

type OpenStore = ReturnType<ReturnType<typeof openBrowser>["visit"]>;
const projectOf = (store: OpenStore) => store.getSnapshot().activeWorkspace?.id ?? "";
const turnsOf = (store: OpenStore) => store.getSnapshot().messages.map((message) => message.role);
const promptsOf = (store: OpenStore) =>
  store.getSnapshot().messages.filter((message) => message.role === "user").map((message) => message.content.text);

test("a first project keeps its prompt once, and the sandbox does not replace it on a change it cannot make", async () => {
  const browser = openBrowser();
  try {
    const first = browser.visit();
    await first.startDemoMode();
    await first.sendPrompt("Build me an invoice tracker with paid and unpaid tabs", true);
    const project = first.getSnapshot().activeWorkspace?.id ?? "";
    const built = first.getSnapshot().files["src/App.tsx"];
    expect(built).toContain("Retainer");

    const reloaded = browser.visit();
    await reloaded.hydrate();
    await reloaded.openWorkspace(project);
    const turns = () => reloaded.getSnapshot().messages.map((message) => message.role);
    expect(turns()).toEqual(["user", "assistant"]);

    await reloaded.sendPrompt("Add a search box above the list", true);
    expect(turns()).toEqual(["user", "assistant", "user", "assistant"]);
    expect(reloaded.getSnapshot().messages.at(-1)?.content.text).toContain("I left your app as it is");
    expect(reloaded.getSnapshot().files["src/App.tsx"]).toBe(built);
  } finally {
    browser.close();
  }
});

test("a first prompt is kept once and in full when the free Puter build fails, also after it is sent again", async () => {
  const browser = openBrowser();
  try {
    browser.signIn();
    const failing = puterStandIn(() => Promise.reject(new Error("Puter is down")));
    const first = browser.visit(failing);
    await first.hydrate();
    await first.sendPrompt(LONG_PROMPT, true);
    expect(first.getSnapshot().urgentAlert).toContain("Puter is down");

    const answering = puterStandIn(() => Promise.resolve({ message: { content: "Here is your tracker." } }));
    const reloaded = await browser.reopen(projectOf(first), answering);
    expect(promptsOf(reloaded)).toEqual([LONG_PROMPT]);

    await reloaded.sendPrompt(LONG_PROMPT, true);
    expect(turnsOf(reloaded)).toEqual(["user", "assistant"]);
    const answered = await browser.reopen(projectOf(first), answering);
    expect(turnsOf(answered)).toEqual(["user", "assistant"]);

    await answered.sendPrompt("Make it blue", true);
    await answered.sendPrompt("Make it blue", true);
    expect(promptsOf(await browser.reopen(projectOf(first)))).toEqual([LONG_PROMPT, "Make it blue", "Make it blue"]);
  } finally {
    browser.close();
  }
});

test("a first prompt is kept once and in full when the server refuses the build and opens billing", async () => {
  const browser = openBrowser();
  try {
    const first = browser.visit();
    await first.startDemoMode();
    const { user, billing } = first.getSnapshot().auth;
    const spent = browser.app.billingService.reserveHold(user?.id ?? "", "another-project", "frontier_code", {
      isDemo: true,
      meter: "MeteredInference",
      requiredCredits: billing?.availableCredits ?? 0,
    });
    expect(spent.ok).toBe(true);
    await first.sendPrompt(LONG_PROMPT, true);
    expect(first.getSnapshot().openModal).toBe("billing");
    expect(promptsOf(await browser.reopen(projectOf(first)))).toEqual([LONG_PROMPT]);
  } finally {
    browser.close();
  }
});

test("a prompt too big to send along with a new project still starts it", async () => {
  const browser = openBrowser();
  try {
    const first = browser.visit();
    await first.startDemoMode();
    const prompt = `Build a price list app for these goods: ${"自行车、价格表、".repeat(4000)}`.slice(0, 32_000).trim();
    await first.sendPrompt(prompt, true);
    expect(first.getSnapshot().urgentAlert).toBeNull();
    expect(promptsOf(await browser.reopen(projectOf(first)))).toEqual([prompt]);
  } finally {
    browser.close();
  }
});

test("a suggested build and a first prompt with a picture are each kept once", async () => {
  const browser = openBrowser();
  try {
    const first = browser.visit();
    await first.startDemoMode();
    const card = first.getSnapshot().context.suggestions.find((item) => item.title === "Friday Retainer & Invoice Cockpit");
    if (!card) throw new Error("The sandbox offers this card");
    await first.launchSuggestion(card);
    const suggested = await browser.reopen(projectOf(first));
    expect(turnsOf(suggested)).toEqual(["user", "assistant"]);
    expect(promptsOf(suggested)).toEqual([card.seedPrompt]);

    const picture = { name: "shop.png", mediaType: "image/png", dataUrl: PIXEL } as const;
    const second = await browser.reopen(projectOf(first));
    second.returnHome();
    await second.sendPrompt("Build a page that looks like this", true, [picture]);
    expect(projectOf(second)).not.toBe(projectOf(first));
    const { messages } = (await browser.reopen(projectOf(second))).getSnapshot();
    expect(messages.map((message) => message.role)).toEqual(["user", "assistant"]);
    expect(messages[0]?.content.attachments).toEqual([picture]);
  } finally {
    browser.close();
  }
});

test("the sandbox leaves its ready-made apps and an imported app alone", async () => {
  const browser = openBrowser();
  try {
    const store = browser.visit();
    await store.startDemoMode();
    for (const title of ["Q2 Launch Checklist", "Async Design Review Portal"]) {
      const readyMade = store.getSnapshot().workspaces.find((workspace) => workspace.title === title);
      await store.openWorkspace(readyMade?.id ?? "");
      const before = store.getSnapshot().files["src/App.tsx"];
      expect(before).toContain(title);
      await store.sendPrompt("Make the header blue", true);
      expect(store.getSnapshot().messages.at(-1)?.content.text).toContain("I left your app as it is");
      expect(store.getSnapshot().files["src/App.tsx"]).toBe(before);
    }

    await store.importProjectFiles("My shop", { "index.html": "<h1>My shop</h1>" });
    const imported = store.getSnapshot().files;
    expect(Object.keys(imported).toSorted()).toEqual(["index.html", "package.json"]);
    expect(imported["index.html"]).toBe("<h1>My shop</h1>");
    await store.sendPrompt("Make the header blue", true);
    expect(store.getSnapshot().messages.at(-1)?.content.text).toContain("I left your app as it is");
    expect(store.getSnapshot().files).toEqual(imported);
  } finally {
    browser.close();
  }
});

test("the sandbox builds an app after planning it in the same project", async () => {
  const browser = openBrowser();
  try {
    const store = browser.visit();
    await store.startDemoMode();
    store.setChatIntent("discuss");
    await store.sendPrompt("Build me an invoice tracker with paid and unpaid tabs", true);
    expect(store.getSnapshot().messages.at(-1)?.content.text).toContain("Plan for");
    store.setChatIntent("build");
    await store.sendPrompt("Build the invoice tracker from this plan", true);
    expect(store.getSnapshot().files["src/App.tsx"]).toContain("Retainer");
  } finally {
    browser.close();
  }
});
