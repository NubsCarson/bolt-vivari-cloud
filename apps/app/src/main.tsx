import { Layer, ManagedRuntime } from "effect";
import * as KeyValueStore from "effect/persistence/KeyValueStore";
import { StrictMode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { ready } from "../gen/app.react.ts";
import { App } from "./App.tsx";
import { greeter, linked } from "./greeter.vibe";
import { nameIn } from "./link.ts";
import "./main.css";

const root = createRoot(document.getElementById("root")!);
const runtimeOf = (layer: typeof greeter) => ManagedRuntime.make(Layer.provide(layer, KeyValueStore.layerStorage(() => localStorage)));
type Greeter = ReturnType<typeof runtimeOf>;

let latest = runtimeOf(greeter);
let showing: Greeter | undefined;
const carried = nameIn(location.search);
const opened = carried ? latest.runPromiseExit(linked({ type: "greet", name: carried })) : Promise.resolve(undefined);

async function show(runtime: Greeter) {
  const greeted = await opened;
  await ready(runtime);
  if (runtime !== latest) return runtime.dispose();
  // eslint-disable-next-line @eslint-react/dom-no-flush-sync -- the previous runtime is disposed only once no mounted component holds it
  flushSync(() => root.render(<StrictMode><App runtime={runtime} greeted={greeted} /></StrictMode>));
  const previous = showing;
  showing = runtime;
  return previous?.dispose();
}

void show(latest);

import.meta.hot?.accept("./greeter.vibe", (saved) => {
  if (saved === undefined) return;
  if (!Layer.isLayer(saved.greeter)) return import.meta.hot!.invalidate("greeter.vibe no longer exports greeter");
  latest = runtimeOf(saved.greeter as typeof greeter);
  void show(latest);
});
