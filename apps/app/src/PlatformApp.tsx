import { useSyncExternalStore } from "react";
import { X } from "lucide-react";
import { SIGNED_OUT_ERROR } from "@repo/contracts";
import { Alert, Button } from "@repo/ui";
import { BillingDialog } from "./components/BillingDialog.tsx";
import { ChatHome } from "./components/ChatHome.tsx";
import { CommandPalette } from "./components/CommandPalette.tsx";
import { EnvVarsDialog } from "./components/EnvVarsDialog.tsx";
import { ImportProjectDialog } from "./components/ImportProjectDialog.tsx";
import { BillingReturnNotice } from "./components/PlanNotices.tsx";
import { PrivacyDialog } from "./components/PrivacyDialog.tsx";
import { PublishDialog } from "./components/PublishDialog.tsx";
import { PuterAuthBridge } from "./components/PuterAuthBridge.tsx";
import { StudioWorkbench } from "./components/StudioWorkbench.tsx";
import { TopBar } from "./components/TopBar.tsx";
import { UnavailablePage } from "./components/UnavailablePage.tsx";
import { WorkspaceSidebar } from "./components/WorkspaceSidebar.tsx";
import { type PlatformStore, createPlatformStore } from "./state/platform-store.ts";

let defaultStore: PlatformStore | null = null;

function getDefaultStore(): PlatformStore {
  if (!defaultStore) {
    defaultStore = createPlatformStore();
  }
  return defaultStore;
}

export interface PlatformAppProps {
  readonly store?: PlatformStore;
}

export function PlatformApp({ store }: PlatformAppProps) {
  const activeStore = store ?? getDefaultStore();
  const snapshot = useSyncExternalStore(activeStore.subscribe, activeStore.getSnapshot, activeStore.getSnapshot);
  if (snapshot.route.kind === "puter_auth") {
    return <PuterAuthBridge />;
  }
  const isStudio = snapshot.route.kind === "studio";
  const showDemoNotice =
    snapshot.auth.authenticated &&
    snapshot.auth.isDemo &&
    snapshot.health?.allowDemoMode !== false;

  return (
    <div
      className={
        isStudio
          ? "flex h-dvh flex-col overflow-hidden bg-background text-foreground"
          : "flex min-h-dvh flex-col bg-background text-foreground"
      }
    >
      <a
        href={isStudio ? "#studio-heading" : "#home-heading"}
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-primary focus:px-3 focus:py-1.5 focus:text-xs focus:font-medium focus:text-primary-foreground"
      >
        Skip to content
      </a>

      <TopBar snapshot={snapshot} store={activeStore} />

      {showDemoNotice && (
        <div
          role="region"
          aria-label="Sandbox Demo notice"
          className="shrink-0 border-b border-border bg-surface-chrome/90 px-4 py-1.5"
        >
          <div className="mx-auto flex w-full max-w-5xl flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-2">
              <span className="size-1.5 rounded-full bg-info" aria-hidden="true" />
              <span className="font-mono font-medium text-foreground">Sandbox Demo</span>
              <span>·</span>
              <span>Canned preview templates &amp; simulated billing.</span>
            </span>
            <button
              type="button"
              data-auth-url="/api/auth/google/start?mode=signin"
              onClick={() => void activeStore.startGoogleAuth("signin")}
              className="font-medium text-foreground underline decoration-border underline-offset-4 transition-colors hover:decoration-foreground"
            >
              Sign in with Google for real AI
            </button>
          </div>
        </div>
      )}

      {snapshot.urgentAlert && (
        <div className={`mx-auto w-full max-w-3xl shrink-0 px-4 pt-3 ${isStudio ? "" : "sticky top-15 z-20"}`}>
          <Alert variant="destructive" className="flex items-center justify-between gap-3">
            <span>{snapshot.urgentAlert}</span>
            {snapshot.urgentAlert.includes(SIGNED_OUT_ERROR) && (
              <Button
                variant="outline"
                size="sm"
                className="ml-auto h-7 shrink-0 text-xs"
                onClick={() => void activeStore.startGoogleAuth("signin")}
              >
                Sign in
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon"
              aria-label="Dismiss alert"
              onClick={() => activeStore.clearAlert()}
              className="size-7"
            >
              <X className="size-3.5" aria-hidden="true" />
            </Button>
          </Alert>
        </div>
      )}

      <BillingReturnNotice snapshot={snapshot} store={activeStore} />

      <div className={`flex min-h-0 flex-1 ${isStudio ? "overflow-hidden" : ""}`}>
        <WorkspaceSidebar snapshot={snapshot} store={activeStore} />
        <div className={`flex min-w-0 flex-1 flex-col ${isStudio ? "min-h-0 overflow-hidden" : ""}`}>
          {isStudio ? (
            <StudioWorkbench snapshot={snapshot} store={activeStore} />
          ) : snapshot.route.kind === "unavailable" ? (
            <UnavailablePage reason={snapshot.route.reason} store={activeStore} />
          ) : (
            <ChatHome snapshot={snapshot} store={activeStore} />
          )}
        </div>
      </div>

      <BillingDialog snapshot={snapshot} store={activeStore} />
      <PrivacyDialog snapshot={snapshot} store={activeStore} />
      <PublishDialog snapshot={snapshot} store={activeStore} />
      <EnvVarsDialog snapshot={snapshot} store={activeStore} />
      <ImportProjectDialog snapshot={snapshot} store={activeStore} />
      <CommandPalette snapshot={snapshot} store={activeStore} />

      <p role="status" aria-live="polite" className="sr-only">
        {snapshot.announcement}
      </p>
    </div>
  );
}
