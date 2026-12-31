import { KeyRound, Sparkles, X, Zap } from "lucide-react";
import { Button } from "@repo/ui";
import type { PlatformSnapshot, PlatformStore } from "../state/platform-store.ts";
import { getFreeStarterStatus, nextFreeBuildsAt, shouldShowFreeAiContinueCard } from "../state/types.ts";

export interface FreeAiContinueCardProps {
  readonly snapshot: PlatformSnapshot;
  readonly store: PlatformStore;
  readonly compact?: boolean;
}

export function FreeAiContinueCard({ snapshot, store, compact = false }: FreeAiContinueCardProps) {
  if (!shouldShowFreeAiContinueCard(snapshot)) {
    return null;
  }

  const freeStarter = getFreeStarterStatus(snapshot);
  const notice = snapshot.starterNotice;
  const isPoolExhausted = notice === "pool_exhausted" || Boolean(freeStarter?.globalExhausted);
  const isDisabled = notice === "disabled" || freeStarter?.enabled === false;
  const dailyLimit = freeStarter?.dailyLimit ?? 3;

  const heading = isPoolExhausted
    ? "Today's free builds are full"
    : isDisabled
      ? "Choose how to keep building"
      : `You've used your ${dailyLimit} free builds today`;

  const resets = isDisabled ? "" : `New ones come ${nextFreeBuildsAt()}. `;
  const description =
    resets +
    "Connect a free Puter account to keep building with no limits, or upgrade to Pro for smarter models and image uploads.";

  return (
    <section
      role="region"
      aria-label="Continue building options"
      className={`flex flex-col gap-3 rounded-xl border border-border bg-surface-chrome/90 text-left shadow-panel ${
        compact ? "p-3 max-lg:gap-2 max-lg:p-2" : "p-4"
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 className="text-xs font-semibold text-foreground sm:text-sm">{heading}</h2>
          <p className={`text-xs leading-relaxed text-muted-foreground ${compact ? "max-lg:hidden" : ""}`}>
            {description}
          </p>
        </div>
        {notice && (
          <button
            type="button"
            aria-label="Dismiss notice"
            onClick={() => store.dismissStarterNotice()}
            className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X className="size-3.5" aria-hidden="true" />
          </button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="primary"
          size="sm"
          onClick={() => store.openPuterAuthBridge()}
          className="h-8 gap-1.5 rounded-lg px-3 text-xs"
        >
          <Sparkles className="size-3.5 shrink-0" aria-hidden="true" />
          <span>Continue free with Puter</span>
        </Button>

        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => store.openModal("billing", "plans")}
          className="h-8 gap-1.5 rounded-lg px-3 text-xs"
        >
          <Zap className="size-3.5 shrink-0" aria-hidden="true" />
          <span>See plans ($20/mo)</span>
        </Button>

        <button
          type="button"
          onClick={() => store.openModal("billing", "models")}
          className="inline-flex h-8 items-center gap-1 rounded-lg px-2 text-xs text-muted-foreground underline decoration-border underline-offset-4 transition-colors hover:text-foreground hover:decoration-foreground"
        >
          <KeyRound className="size-3 shrink-0" aria-hidden="true" />
          <span>Use my own API key</span>
        </button>
      </div>
    </section>
  );
}
