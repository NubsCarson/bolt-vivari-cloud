import { useRef, useState } from "react";
import { ArrowLeft, CheckCircle2, Loader2, LogOut, Sparkles } from "lucide-react";
import { Button } from "@repo/ui";
import {
  getPuterUser,
  hasStoredPuterToken,
  isPuterSignedIn,
  type PuterSdkClient,
  type PuterUserSummary,
  sanitizeReturnToPath,
  signInWithPuter,
  signOutPuter,
} from "../lib/puter-ai.ts";

export interface PuterAuthBridgeProps {
  readonly returnTo?: string | null;
  readonly sdk?: PuterSdkClient;
  readonly onNavigate?: (targetPath: string) => void;
}

function readReturnToFromLocation(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return new URLSearchParams(window.location.search).get("returnTo");
  } catch {
    return null;
  }
}

function defaultNavigate(targetPath: string): void {
  if (typeof window !== "undefined") {
    window.location.assign(targetPath);
  }
}

function BridgeWordmark() {
  return (
    <div className="inline-flex items-center gap-2 font-mono text-base font-semibold tracking-tight text-foreground">
      <svg viewBox="0 0 64 64" className="size-5 shrink-0 text-foreground" aria-hidden="true">
        <polygon points="4,8 60,8 32,58" fill="currentColor" />
        <rect x="11" y="19" width="42" height="5" fill="var(--background)" />
        <rect x="13" y="24" width="16" height="6" fill="var(--background)" />
        <rect x="16" y="30" width="10" height="4" fill="var(--background)" />
        <rect x="35" y="24" width="16" height="6" fill="var(--background)" />
        <rect x="38" y="30" width="10" height="4" fill="var(--background)" />
        <rect x="16" y="25" width="3" height="3" fill="currentColor" />
        <rect x="20" y="28" width="3" height="3" fill="currentColor" />
        <rect x="38" y="25" width="3" height="3" fill="currentColor" />
        <rect x="42" y="28" width="3" height="3" fill="currentColor" />
      </svg>
      <span>
        <span className="text-muted-foreground">&lt;</span>
        <span>vibecel</span>
        <span className="text-muted-foreground">/&gt;</span>
      </span>
    </div>
  );
}

export function PuterAuthBridge({
  returnTo,
  sdk,
  onNavigate = defaultNavigate,
}: PuterAuthBridgeProps) {
  const safeReturnTo = sanitizeReturnToPath(
    returnTo !== undefined ? returnTo : readReturnToFromLocation(),
  );
  const [checking, setChecking] = useState(() => Boolean(sdk) || hasStoredPuterToken());
  const [busy, setBusy] = useState(false);
  const [connectedUser, setConnectedUser] = useState<PuterUserSummary | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const checkedRef = useRef(false);

  const attachStatusCheck = (node: HTMLElement | null) => {
    if (!node || checkedRef.current) return;
    checkedRef.current = true;
    if (!sdk && !hasStoredPuterToken()) {
      setChecking(false);
      return;
    }
    void (async () => {
      try {
        const signedIn = await isPuterSignedIn(sdk);
        if (signedIn) {
          const user = await getPuterUser(sdk);
          setConnectedUser(user ?? { username: "puter-user" });
        }
      } catch {
        setConnectedUser(null);
      } finally {
        setChecking(false);
      }
    })();
  };

  const handleConnect = async () => {
    if (busy) return;
    setBusy(true);
    setErrorMessage(null);
    try {
      const user = await signInWithPuter(sdk);
      setConnectedUser(user);
      onNavigate(safeReturnTo);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Could not complete Puter sign-in. Please try again.",
      );
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnect = async () => {
    if (busy) return;
    setBusy(true);
    setErrorMessage(null);
    try {
      await signOutPuter(sdk);
      setConnectedUser(null);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Could not disconnect Puter.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <main
      ref={attachStatusCheck}
      data-obsidian="hero-glow"
      className="flex min-h-dvh w-full items-center justify-center bg-background px-4 py-12 text-foreground"
    >
      <div
        data-obsidian="glass"
        className="w-full max-w-md rounded-xl border border-border p-6 shadow-elevated sm:p-8"
      >
        <div className="flex items-center justify-between gap-3">
          <BridgeWordmark />
          <span className="rounded-md border border-border bg-surface-elevated px-2 py-0.5 font-mono text-[11px] text-muted-foreground shadow-control">
            Free AI
          </span>
        </div>

        <h1 className="mt-6 text-xl font-semibold tracking-tighter text-foreground">
          {connectedUser ? "Puter connected" : "Continue free with Puter"}
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
          Sign in with a free Puter account to unlock unlimited free builds in Vibecel — no credit
          card or API key needed.
        </p>

        {errorMessage && (
          <div
            role="alert"
            className="mt-4 rounded-xl border border-destructive/40 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive"
          >
            {errorMessage}
          </div>
        )}

        <div className="mt-6 flex flex-col gap-2.5">
          {checking ? (
            <div className="flex items-center justify-center gap-2 rounded-xl border border-border bg-background/60 px-4 py-3 text-xs text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              <span>Checking Puter session...</span>
            </div>
          ) : connectedUser ? (
            <>
              <div className="flex items-center justify-between gap-2 rounded-xl border border-border bg-background/70 px-3.5 py-2.5 text-xs">
                <span className="inline-flex min-w-0 items-center gap-2 font-medium text-foreground">
                  <CheckCircle2 className="size-4 shrink-0 text-ok" aria-hidden="true" />
                  <span className="truncate font-mono">@{connectedUser.username}</span>
                </span>
                <span className="shrink-0 font-mono text-[11px] text-muted-foreground">Ready</span>
              </div>
              <Button
                type="button"
                disabled={busy}
                onClick={() => onNavigate(safeReturnTo)}
                className="h-10 w-full rounded-xl"
              >
                Return to Vibecel
              </Button>
              <Button
                type="button"
                variant="ghost"
                disabled={busy}
                onClick={() => void handleDisconnect()}
                className="h-9 w-full rounded-xl text-xs text-muted-foreground hover:text-foreground"
              >
                <LogOut className="size-3.5" aria-hidden="true" />
                Disconnect Puter
              </Button>
            </>
          ) : (
            <Button
              type="button"
              disabled={busy}
              onClick={() => void handleConnect()}
              className="h-10 w-full rounded-xl"
            >
              {busy ? (
                <Loader2 className="size-4 animate-spin" aria-hidden="true" />
              ) : (
                <Sparkles className="size-4" aria-hidden="true" />
              )}
              {busy ? "Connecting Puter..." : "Connect Puter Account"}
            </Button>
          )}
        </div>

        <div className="mt-6 flex items-center justify-between border-t border-border/70 pt-4 text-xs text-muted-foreground">
          <a
            href={safeReturnTo}
            onClick={(event) => {
              event.preventDefault();
              onNavigate(safeReturnTo);
            }}
            className="inline-flex items-center gap-1.5 transition-colors hover:text-foreground"
          >
            <ArrowLeft className="size-3.5" aria-hidden="true" />
            <span>Back to Vibecel</span>
          </a>
          <span className="font-mono text-[11px]">Private session</span>
        </div>
      </div>
    </main>
  );
}
