import type { PlatformSnapshot } from "../state/platform-store.ts";
import { isSending } from "../state/types.ts";
import { isWorkspaceOpening } from "./app-phase.ts";

// spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
export function StoppedNote({ snapshot }: { readonly snapshot: PlatformSnapshot }) {
  const working = isSending(snapshot) || snapshot.autoRepair.active || isWorkspaceOpening(snapshot);
  if (working || snapshot.messages.at(-1)?.role !== "user") return null;
  return (
    <p className="text-xs text-muted-foreground">
      There is no answer yet. If nothing is running, send it again.
    </p>
  );
}
