import path from "node:path";
import { pathToFileURL } from "node:url";

export interface RunningServer {
  readonly origin: string;
  stop(): Promise<void>;
}

const STARTERS = {
  google: "startGoogleEmulator",
  openrouter: "startOpenRouterEmulator",
  stripe: "startStripeEmulator",
} as const;

export async function startEmulator(name: keyof typeof STARTERS): Promise<RunningServer> {
  const file = path.resolve(import.meta.dirname, "../../../../emulators", `${name}.ts`);
  const module = (await import(pathToFileURL(file).href)) as Record<
    string,
    (() => Promise<RunningServer>) | undefined
  >;
  const start = module[STARTERS[name]];
  if (!start) {
    throw new Error(`No emulator called ${name}`);
  }
  return start();
}
