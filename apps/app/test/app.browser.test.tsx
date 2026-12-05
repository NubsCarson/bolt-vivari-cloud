import { Layer, ManagedRuntime } from "effect";
import * as KeyValueStore from "effect/persistence/KeyValueStore";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { runModel } from "vibestack/testing";
import * as greeterModel from "../gen/app.ts";
import type { Machine } from "../gen/app.effect.vibe";
import { ready, useMachine } from "../gen/app.react.ts";
import { App, type AppProps } from "../src/App.tsx";
import { greeter, linked } from "../src/greeter.vibe";
import { linkTo, nameIn } from "../src/link.ts";

const opened: { container: HTMLDivElement; root: Root; runtime: ManagedRuntime.ManagedRuntime<Machine, unknown> }[] = [];
function SharedGreeting({ runtime }: Pick<(typeof opened)[number], "runtime">) {
  const { state } = useMachine(runtime);
  if (!state) throw new Error("A child lost the machine snapshot its parent already read");
  return <output aria-label="Shared greetings">{state.count}</output>;
}

function OpenedApp({ runtime, greeted }: AppProps) {
  const { state } = useMachine(runtime);
  return <><App runtime={runtime} greeted={greeted} />{state && <SharedGreeting runtime={runtime} />}</>;
}

const environment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
const previousActEnvironment = environment.IS_REACT_ACT_ENVIRONMENT;

async function closeOpened() {
  for (const { container, root, runtime } of opened.splice(0)) {
    await act(() => Promise.resolve(root.unmount()));
    container.remove();
    await runtime.dispose();
  }
}

/** The page opened at `search`, over the browser's own localStorage, as main.tsx opens it. */
async function open(search = "") {
  await closeOpened();
  const runtime = ManagedRuntime.make(Layer.provide(greeter, KeyValueStore.layerStorage(() => localStorage)));
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  opened.push({ container, root, runtime });
  const carried = nameIn(search);
  const greeted = carried ? await runtime.runPromiseExit(linked({ type: "greet", name: carried })) : undefined;
  await ready(runtime);
  await act(() => Promise.resolve(root.render(<OpenedApp runtime={runtime} greeted={greeted} />)));
}

async function cleanup() {
  await closeOpened();
  localStorage.clear();
}

beforeAll(() => { environment.IS_REACT_ACT_ENVIRONMENT = true; });
afterEach(cleanup);
afterAll(() => { environment.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment; });

const storedGreeter = (): unknown => JSON.parse(localStorage.getItem("greeter") ?? "null");

/** Fills localStorage until it takes no more, as a browser's quota does. */
function fill() {
  for (let size = 1 << 22; size > 0; size >>= 1)
    for (let i = 0; ; i++) try { localStorage.setItem(`fill${size}.${i}`, "x".repeat(size)); } catch { break; }
}

// spec/app/index.md, "Story: Say hello"
// A link greets its name once, however often it is opened: typed after a second opening, Ada is the second greeting.
// Greeting disables the button that was clicked, and a browser then drops its focus: the page hands it to the name, so
// the next one is typed at once. The greeter is in the browser's own localStorage, at its quota in the end.
it("Say hello from a link, then one name after another, until the store is full", async () => {
  await open(linkTo("Ada"));
  await expect.poll(storedGreeter).toEqual({ name: "Ada", count: 1 });
  await expect.element(page.getByRole("status", { name: "Shared greetings" })).toHaveTextContent("1");
  // spec/app/index.md, "Every step says hello to the name it greeted, once"; spec/app/words.md, "A page says hello to a name"
  await expect.element(page.getByRole("status").filter({ hasText: "Hello, Ada!" })).toBeInTheDocument();
  // spec/app/index.md, "Only a name that is not empty can be greeted, and a link greets only a name not greeted last"
  await open(linkTo("Ada"));

  const name = page.getByRole("textbox", { name: "Name" }), greet = page.getByRole("button", { name: "Greet" });
  await act(() => userEvent.type(name, "Ada"));
  await act(() => userEvent.click(greet));
  await expect.poll(storedGreeter).toEqual({ name: "Ada", count: 2 });
  await expect.poll(() => document.activeElement).toBe(name.element());
  await expect.element(greet).toBeDisabled();
  await act(() => userEvent.keyboard("Grace{Enter}"));
  await expect.poll(storedGreeter).toEqual({ name: "Grace", count: 3 });
  await expect.element(page.getByRole("status", { name: "Shared greetings" })).toHaveTextContent("3");

  fill();
  await act(() => userEvent.keyboard("Margaret{Enter}"));
  await expect.element(page.getByRole("alert")).toBeVisible();
  expect(storedGreeter()).toEqual({ name: "Grace", count: 3 });
});

// spec/app/index.md, "Story: Say hello"; spec/app/index.md, "Only a name that is not empty can be greeted, and a link greets only a name not greeted last"; spec/app/index.md, "The greeter can give a second greeting"
it("Model-based traversal covers typed, linked, and refused greetings", async () => {
  const report = await runModel(greeterModel, {
    setup: async () => {
      await cleanup();
      await open("");
      return undefined;
    },
    teardown: cleanup,
    events: {
      greet: async (event, _ctx, { allowed, by }) => {
        if (by === "Linked") {
          await open(linkTo(event.name));
          return;
        }
        const name = page.getByRole("textbox", { name: "Name" });
        const greet = page.getByRole("button", { name: "Greet" });
        await act(() => userEvent.clear(name));
        if (event.name) await act(() => userEvent.type(name, event.name));
        if (!allowed) {
          await expect.element(greet).toBeDisabled();
          return;
        }
        await act(() => userEvent.click(greet));
      },
    },
    assertState: async (state) => {
      await expect.poll(storedGreeter).toEqual(state.count === 0 ? null : state);
      await expect.element(page.getByRole("status", { name: "Shared greetings" })).toHaveTextContent(String(state.count));
      await expect.element(page.getByRole("button", { name: "Greet" })).toBeDisabled();
    },
  }, {
    events: [
      { type: "greet", name: "", by: "Typed" },
      { type: "greet", name: "Ada", by: "Linked" },
      { type: "greet", name: "Ada", by: "Typed" },
      { type: "greet", name: "Grace", by: "Linked" },
    ],
    strategy: "transitions",
    predicates: { greetedTwice: greeterModel.sometimesGreetedTwice },
    assertCoverage: true,
  });

  expect(report.paths).toBeGreaterThan(0);
  expect(report.coverage.transitions).toEqual({ total: 1, accepted: ["greet"], refused: ["greet"], uncovered: [] });
});
