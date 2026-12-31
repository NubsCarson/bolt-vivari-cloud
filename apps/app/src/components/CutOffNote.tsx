import type { ChatMessage } from "@repo/contracts";
import { Button } from "@repo/ui";
import type { PlatformSnapshot, PlatformStore } from "../state/platform-store.ts";

// spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
export function CutOffNote({
  message,
  snapshot,
  store,
}: {
  readonly message: ChatMessage;
  readonly snapshot: PlatformSnapshot;
  readonly store: PlatformStore;
}) {
  const { chatIntent, finishReason, unfinishedFile } = message.content;
  if (finishReason !== "length") return null;
  const isLast = snapshot.messages.at(-1)?.id === message.id;
  const finish = () =>
    void store.sendPrompt(
      unfinishedFile
        ? `Go on and finish: write ${unfinishedFile} completely.`
        : "Your last answer stopped before the end. Go on where you stopped and finish it.",
      snapshot.route.kind === "studio",
      undefined,
      chatIntent,
    );
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <p>
        The answer was too long and stopped before the end.
        {unfinishedFile ? ` ${unfinishedFile} is not written yet.` : ""}
      </p>
      {isLast && !snapshot.busyChat && !snapshot.autoRepair.active && (
        <Button type="button" variant="outline" size="sm" className="h-6 px-2 text-xs" onClick={finish}>
          Finish it
        </Button>
      )}
    </div>
  );
}
