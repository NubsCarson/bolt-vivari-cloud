// spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
import { expect, test } from "vitest";
import { createApiApp } from "../apps/api/src/app.ts";
import { createPlatformApiClient } from "../apps/app/src/api/client.ts";
import { createPlatformStore } from "../apps/app/src/state/platform-store.ts";
import { createTestStudioController } from "../apps/app/src/vivari/bridge.ts";
import { createNodeSqliteDbStore } from "../packages/db/src/index.ts";

const ORIGIN = "http://127.0.0.1:4325";

function openBrowser() {
  const db = createNodeSqliteDbStore(":memory:");
  const app = createApiApp({ db, env: { APP_BASE_URL: ORIGIN } });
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
  const visit = () =>
    createPlatformStore(createPlatformApiClient(browserFetch), {
      autoHydrate: false,
      controllerFactory: createTestStudioController,
    });
  return { visit, close: () => db.close() };
}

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
