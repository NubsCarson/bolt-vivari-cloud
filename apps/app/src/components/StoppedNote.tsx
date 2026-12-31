import type { PlatformSnapshot } from "../state/platform-store.ts";
import { isWorkspaceOpening } from "./app-phase.ts";

// spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
export function StoppedNote({ snapshot }: { readonly snapshot: PlatformSnapshot }) {
  const working = snapshot.busyChat || snapshot.autoRepair.active || isWorkspaceOpening(snapshot);
  if (working || snapshot.messages.at(-1)?.role !== "user") return null;
  return (
    <p className="text-xs text-muted-foreground">
      This was stopped before it was finished. Send it again.
    </p>
  );
}
