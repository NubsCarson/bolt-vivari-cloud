// spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
import type { Driver, Options } from "../../gen/studioSession.conformance.ts";
import type { Event, StudioPhase, StudioSession } from "../../gen/studioSession.ts";
import type { VivariPreviewCheckResult } from "../../packages/contracts/src/index.ts";
import {
  createVivariStudioController,
  type VivariStudioController,
} from "../../packages/vivari-studio/src/controller.ts";
import type { VivariWorkspaceRuntime } from "../../packages/vivari-studio/src/runtime-adapter.ts";

interface StudioEntity {
  readonly controller: VivariStudioController;
  readonly detachIframe: () => void;
  phase: StudioPhase;
  nextVisibleHealthy: boolean;
}

const PREVIEW_PORT = 5173;
const PREVIEW_ORIGIN = "http://bolt-preview.localhost:5173";

const entities = new Map<string, StudioEntity>();

function makePreviewResult(passed: boolean): VivariPreviewCheckResult {
  return {
    passed,
    visibleTextLength: passed ? 120 : 0,
    matchedExpectedText: passed,
    errors: passed ? [] : ["Preview iframe blank after startup error"],
    hasViteOverlay: !passed,
    checkedAt: 1_765_000_000_000,
  };
}

function createDeterministicRuntime(): {
  readonly runtime: VivariWorkspaceRuntime;
  readonly emitServerReady: () => void;
} {
  const serverListeners = new Set<(port: number, baseUrl: string) => void>();
  const runtime: VivariWorkspaceRuntime = {
    workdir: "/home/project",
    previewOrigin: PREVIEW_ORIGIN,
    readFile: () => Promise.resolve(""),
    writeFile: () => Promise.resolve(),
    mkdir: () => Promise.resolve(),
    rm: () => Promise.resolve(),
    readdir: () => Promise.resolve([]),
    mount: () => Promise.resolve(),
    exportFiles: () => Promise.resolve({ files: [], truncated: false }),
    snapshot: () => Promise.resolve(new Uint8Array()),
    restore: () => Promise.resolve(),
    spawn: () => Promise.reject(new Error("spawn unused in session lifecycle driver")),
    attachPreview: () => () => {},
    onServerReady: (listener) => {
      serverListeners.add(listener);
      return () => {
        serverListeners.delete(listener);
      };
    },
    onPortClose: () => () => {},
    onFsChange: () => () => {},
    teardown: () => {
      serverListeners.clear();
    },
  };
  return {
    runtime,
    emitServerReady: () => {
      for (const listener of serverListeners) {
        listener(PREVIEW_PORT, PREVIEW_ORIGIN);
      }
    },
  };
}

function getOrCreateEntity(key: string): StudioEntity {
  const existing = entities.get(key);
  if (existing) {
    return existing;
  }
  const runtimeBox = createDeterministicRuntime();
  let entityRef: StudioEntity | null = null;
  const controller = createVivariStudioController({
    maxRepairAttempts: 3,
    bootRuntime: () => Promise.resolve(runtimeBox.runtime),
    runFreshCheck: () => Promise.resolve(makePreviewResult(true)),
    probeVisibleFrame: () => Promise.resolve(makePreviewResult(entityRef?.nextVisibleHealthy ?? false)),
  });
  const fakeIframe = { contentWindow: null } as unknown as HTMLIFrameElement;
  const detachIframe = controller.attachVisiblePreviewIframe(fakeIframe);
  const created: StudioEntity = {
    controller,
    detachIframe,
    phase: "ChatHome",
    nextVisibleHealthy: false,
  };
  entityRef = created;
  const originalBoot = controller.boot.bind(controller);
  const bootedController: VivariStudioController = {
    ...controller,
    boot: async (signal) => {
      await originalBoot(signal);
      runtimeBox.emitServerReady();
    },
  };
  const wrapped: StudioEntity = { ...created, controller: bootedController };
  entityRef = wrapped;
  entities.set(key, wrapped);
  return wrapped;
}

function disposeAll(): void {
  for (const entity of entities.values()) {
    entity.detachIframe();
    entity.controller.dispose();
  }
  entities.clear();
}

function observeEntity(key: string): StudioSession {
  const entity = getOrCreateEntity(key);
  const snap = entity.controller.getSnapshot();
  return {
    phase: entity.phase,
    repairAttempts: snap.repairAttempt,
    visibleCrashed: snap.activePreview?.crashed ?? false,
    recoveryNonce: snap.activePreview?.reloadNonce ?? 0,
  };
}

export const driver: Driver<StudioSession> & Disposable = {
  reset() {
    disposeAll();
  },
  async dispatch(key: string, event: Event) {
    const entity = getOrCreateEntity(key);
    const snap = entity.controller.getSnapshot();

    switch (event.type) {
      case "openStudio": {
        if (entity.phase !== "ChatHome") {
          return "refused";
        }
        await entity.controller.boot();
        entity.controller.setRepairAttempt(0);
        entity.phase = "StudioBooting";
        return "accepted";
      }
      case "markReady": {
        if (entity.phase !== "StudioBooting") {
          return "refused";
        }
        entity.nextVisibleHealthy = true;
        await entity.controller.checkPreview({ port: PREVIEW_PORT });
        entity.phase = "StudioReady";
        return "accepted";
      }
      case "reportCrash": {
        if (
          (entity.phase !== "StudioBooting" && entity.phase !== "StudioReady") ||
          snap.repairAttempt >= snap.maxRepairAttempts
        ) {
          return "refused";
        }
        entity.controller.reportPreviewError(PREVIEW_PORT, "Preview runtime crash");
        entity.controller.setRepairAttempt(snap.repairAttempt + 1);
        entity.phase = "AutoRepairing";
        return "accepted";
      }
      case "completeRepair": {
        if (entity.phase !== "AutoRepairing") {
          return "refused";
        }
        entity.nextVisibleHealthy = event.visibleHealthy;
        await entity.controller.checkPreview({ port: PREVIEW_PORT });
        entity.phase = "StudioReady";
        return "accepted";
      }
      case "failRepair": {
        if (entity.phase !== "AutoRepairing") {
          return "refused";
        }
        if (snap.repairAttempt < snap.maxRepairAttempts) {
          entity.controller.setRepairAttempt(snap.repairAttempt + 1);
        } else {
          entity.phase = "ManualError";
        }
        return "accepted";
      }
      case "manualRetry": {
        if (entity.phase !== "ManualError") {
          return "refused";
        }
        entity.controller.setRepairAttempt(0);
        entity.controller.reloadVisiblePreview(PREVIEW_PORT);
        entity.phase = "StudioBooting";
        return "accepted";
      }
    }
  },
  observe(key: string) {
    return observeEntity(key);
  },
  [Symbol.dispose]() {
    disposeAll();
  },
};

export const options: Options<StudioSession> = {
  keys: ["studio_a", "studio_b"],
};
