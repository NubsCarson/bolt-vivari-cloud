import { useState } from "react";
import { ArrowUp, Cpu, Square } from "lucide-react";
import type { SubscriptionTier } from "@repo/contracts";
import { Button, Select, Textarea } from "@repo/ui";
import type { LaneSelection } from "../state/platform-store.ts";

export interface PromptComposerProps {
  readonly lane: LaneSelection;
  readonly tier: SubscriptionTier;
  readonly busy: boolean;
  readonly placeholder: string;
  readonly compact?: boolean;
  readonly onLaneChange: (lane: LaneSelection) => void;
  readonly onSubmit: (prompt: string) => void;
  readonly onStop?: () => void;
}

export function PromptComposer({
  lane,
  tier,
  busy,
  placeholder,
  compact = false,
  onLaneChange,
  onSubmit,
  onStop,
}: PromptComposerProps) {
  const [draft, setDraft] = useState("");
  const canUseReasoning = tier === "scale";

  const submitNow = () => {
    const clean = draft.trim();
    if (!clean || busy) return;
    setDraft("");
    onSubmit(clean);
  };

  return (
    <form
      data-vt="composer"
      className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3 shadow-md transition-colors focus-within:border-ring"
      onSubmit={(event) => {
        event.preventDefault();
        submitNow();
      }}
    >
      <Textarea
        aria-label="Ask or describe what to build"
        placeholder={placeholder}
        value={draft}
        rows={compact ? 2 : 3}
        disabled={busy}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey || (!compact && !event.shiftKey))) {
            event.preventDefault();
            submitNow();
          }
        }}
        className="resize-none border-none bg-transparent px-1 py-0.5 text-sm shadow-none focus-visible:ring-0"
      />
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2">
        <div className="flex items-center gap-2">
          <Cpu className="size-3.5 text-muted-foreground" aria-hidden="true" />
          <Select
            aria-label="Hosted cloud model lane"
            value={lane}
            onChange={(event) => onLaneChange(event.target.value as LaneSelection)}
          >
            <option value="auto">Auto (Cloud Router)</option>
            <option value="fast">Fast (Flash / Haiku)</option>
            <option value="frontier_code">Frontier Code (Sonnet / GPT-4.1)</option>
            <option value="reasoning" disabled={!canUseReasoning}>
              {canUseReasoning ? "Reasoning (Extended Thinking)" : "Reasoning (Scale tier)"}
            </option>
          </Select>
        </div>
        <div className="flex items-center gap-2">
          {!compact && (
            <span className="hidden text-xs text-muted-foreground sm:inline">
              Enter to send · Shift+Enter for newline
            </span>
          )}
          {busy && onStop ? (
            <Button type="button" variant="outline" size="sm" onClick={onStop}>
              <Square className="size-3" aria-hidden="true" />
              <span>Stop</span>
            </Button>
          ) : (
            <Button
              type="submit"
              variant="primary"
              size="sm"
              disabled={draft.trim().length === 0 || busy}
              aria-label="Send prompt"
            >
              <ArrowUp className="size-4" aria-hidden="true" />
              <span>{compact ? "Send" : "Build"}</span>
            </Button>
          )}
        </div>
      </div>
    </form>
  );
}
