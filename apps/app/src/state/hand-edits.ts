import { DEFAULT_REPAIR, type StoreKernel } from "./types.ts";

export interface HandEdits {
  readonly started: () => void;
  readonly saved: () => Promise<void>;
  readonly aiTookOver: () => void;
  readonly ownsCrash: () => boolean;
  readonly crashed: () => Promise<void>;
}

export function createHandEdits(
  kernel: Pick<StoreKernel, "getState" | "setState" | "getStudioController">,
): HandEdits {
  let editedProject: string | null = null;
  let edits = 0;
  let checking = false;

  const isBroken = () => {
    const { previewState, autoRepair } = kernel.getState();
    return !autoRepair.active && Boolean(previewState?.crashed || autoRepair.manualError);
  };
  const ownsCrash = () => editedProject !== null && editedProject === kernel.getState().activeWorkspace?.id;

  const check = async (): Promise<void> => {
    if (checking) return;
    checking = true;
    try {
      for (let seen = -1; seen !== edits && ownsCrash() && isBroken(); ) {
        seen = edits;
        const result = await kernel.getStudioController()?.checkPreview();
        if (!result || !ownsCrash() || kernel.getState().autoRepair.active) return;
        const { autoRepair, previewState } = kernel.getState();
        kernel.setState(
          result.passed
            ? { viewState: "STUDIO_READY", autoRepair: DEFAULT_REPAIR }
            : {
                viewState: "STUDIO_ERROR_MANUAL",
                autoRepair: { ...autoRepair, manualError: previewState?.lastError ?? result.errors.join("\n") },
              },
        );
      }
    } finally {
      checking = false;
    }
  };

  return {
    started: () => {
      editedProject = kernel.getState().activeWorkspace?.id ?? null;
    },
    saved: () => {
      edits += 1;
      return check();
    },
    aiTookOver: () => {
      editedProject = null;
    },
    ownsCrash,
    crashed: check,
  };
}
