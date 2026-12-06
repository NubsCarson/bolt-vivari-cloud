import { useState } from "react";
import {
  CheckCircle2,
  CloudUpload,
  ExternalLink,
  HardDrive,
  PlugZap,
  RefreshCw,
  Server,
  Sparkles,
} from "lucide-react";
import { Alert, Badge, Button, Card, Input, Label, Separator } from "@repo/ui";
import type { PlatformSnapshot, PlatformStore } from "../state/platform-store.ts";

export interface VibeCloudTabSectionProps {
  readonly snapshot: PlatformSnapshot;
  readonly store: PlatformStore;
}

function formatEndpointTag(apiUrl: string): string {
  try {
    const parsed = new URL(apiUrl);
    if (
      (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost") &&
      parsed.port
    ) {
      return `:${parsed.port}`;
    }
    return parsed.host;
  } catch {
    return ":4326";
  }
}

function defaultProjectSlug(title: string | undefined): string {
  return (title ?? "vibecel-app")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32) || "vibecel-app";
}

export function VibeCloudTabSection({ snapshot, store }: VibeCloudTabSectionProps) {
  const { cloud, activeWorkspace } = snapshot;
  const vibe = cloud.vibecloud;
  const probe = vibe.status;
  const storedConn =
    vibe.connection ?? cloud.connections.find((c) => c.provider === "vibecloud" && c.connected) ?? null;

  const [apiUrl, setApiUrl] = useState(probe?.apiUrl ?? "http://127.0.0.1:4326");
  const [token, setToken] = useState("");
  const [projectName, setProjectName] = useState(() => defaultProjectSlug(activeWorkspace?.title));

  const isLive = Boolean(probe?.reachable && probe.mode === "live");
  const endpointTag = formatEndpointTag(probe?.apiUrl ?? apiUrl);
  const cacheQuotaGb = probe?.cacheQuotaGb ?? 20;
  const estimate = vibe.lastDeploy?.estimatedMonthlyUsd ?? {
    provider: "$0.10",
    markup: "$0.02",
    total: "$0.12",
  };
  const lastDeploy = vibe.lastDeploy;

  return (
    <div className="flex flex-col gap-4">
      <Card className="gap-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Server className="size-4 text-primary" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-foreground">VibeCloud Control Plane</h2>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant={isLive ? "ok" : "info"}>
              {isLive ? `Connected to VibeCloud (${endpointTag})` : "VibeCloud Sandbox"}
            </Badge>
            <Badge variant={probe?.cacheEnabled ? "ok" : "secondary"}>
              <HardDrive className="size-3" aria-hidden="true" />
              <span>R2 Turbo Cache v8 · {cacheQuotaGb} GB</span>
            </Badge>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Refresh VibeCloud status"
              disabled={vibe.busy}
              onClick={() => void store.refreshVibeCloud()}
              className="size-7"
            >
              <RefreshCw className="size-3.5" aria-hidden="true" />
            </Button>
          </div>
        </div>

        <p className="text-xs leading-relaxed text-muted-foreground">
          {isLive
            ? `Live VibeCloud API detected at ${probe?.apiUrl}. Deploys ship directly to VibeCloud hosting with Turborepo R2 Cache v8 and dollars-only receipts.`
            : "Point to a running VibeCloud control plane or deploy immediately in VibeCloud Sandbox mode with zero setup."}
        </p>

        <form
          className="grid grid-cols-1 gap-2 sm:grid-cols-5"
          onSubmit={(event) => {
            event.preventDefault();
            const trimmedUrl = apiUrl.trim();
            const trimmedToken = token.trim();
            void store.connectVibeCloud({
              ...(trimmedUrl ? { apiUrl: trimmedUrl } : {}),
              ...(trimmedToken ? { token: trimmedToken } : {}),
            });
            setToken("");
          }}
        >
          <div className="sm:col-span-2">
            <Input
              aria-label="VibeCloud API URL"
              placeholder="http://127.0.0.1:4326"
              value={apiUrl}
              onChange={(event) => setApiUrl(event.target.value)}
            />
          </div>
          <div className="sm:col-span-2">
            <Input
              type="password"
              aria-label="VibeCloud API Token"
              placeholder="Optional token (encrypted server-side)"
              value={token}
              onChange={(event) => setToken(event.target.value)}
            />
          </div>
          <div className="flex items-center gap-1.5">
            <Button type="submit" variant="outline" size="sm" loading={vibe.busy} className="w-full">
              <PlugZap className="size-3.5" aria-hidden="true" />
              <span>{storedConn ? "Update" : "Connect"}</span>
            </Button>
            {storedConn && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={vibe.busy}
                onClick={() => void store.disconnectVibeCloud()}
              >
                Disconnect
              </Button>
            )}
          </div>
        </form>
      </Card>

      <Card className="gap-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-col gap-0.5">
            <Label htmlFor="vibecloud-project-input">1-Click Deploy to VibeCloud</Label>
            <p className="text-xs text-muted-foreground">
              Ships the active Vivari workspace snapshot to VibeCloud with live preview hosting,
              R2 build cache acceleration, and optional synced Supabase public env vars.
            </p>
          </div>
          <Badge variant="outline">Dollars-Only Hosting</Badge>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs">
          <div className="flex items-center gap-1.5 font-medium text-foreground">
            <Sparkles className="size-3.5 text-primary" aria-hidden="true" />
            <span>VibeCloud Dollars-Only Estimate</span>
          </div>
          <span className="font-mono text-muted-foreground tabular-nums">
            Provider {estimate.provider} + 20% Markup {estimate.markup} ={" "}
            <strong className="font-semibold text-foreground">{estimate.total}/mo</strong> · $0.00
            browser preview
          </span>
        </div>

        <div className="flex flex-col gap-2 sm:flex-row">
          <Input
            id="vibecloud-project-input"
            value={projectName}
            onChange={(event) => setProjectName(event.target.value)}
            placeholder="my-vibecel-app"
          />
          <Button
            type="button"
            variant="primary"
            size="sm"
            loading={vibe.busy}
            onClick={() =>
              void store.deployToVibeCloud(
                projectName.trim() || defaultProjectSlug(activeWorkspace?.title),
                Boolean(cloud.activeDbBinding),
              )
            }
          >
            <CloudUpload className="size-3.5" aria-hidden="true" />
            <span>Deploy to VibeCloud</span>
          </Button>
        </div>

        {vibe.deployError && <Alert variant="destructive">{vibe.deployError}</Alert>}

        {lastDeploy && (
          <div className="flex flex-col gap-2.5 rounded-lg border border-border bg-muted/40 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge variant={lastDeploy.status === "ready" ? "ok" : "info"}>
                  <CheckCircle2 className="size-3" aria-hidden="true" />
                  <span>
                    {lastDeploy.mode === "live" ? "Live on VibeCloud" : "VibeCloud Sandbox Ready"}
                  </span>
                </Badge>
                <Badge variant="outline" className="font-mono">
                  {lastDeploy.cacheStatus === "r2_v8_ready" ? "R2 v8 Ready" : "Local Sandbox"}
                </Badge>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button variant="primary" size="sm" asChild>
                  <a href={lastDeploy.liveUrl} target="_blank" rel="noopener noreferrer">
                    <span>Open Preview</span>
                    <ExternalLink className="size-3.5" aria-hidden="true" />
                  </a>
                </Button>
                <Button variant="outline" size="sm" asChild>
                  <a href={lastDeploy.dashboardUrl} target="_blank" rel="noopener noreferrer">
                    <span>VibeCloud Dashboard</span>
                    <ExternalLink className="size-3.5" aria-hidden="true" />
                  </a>
                </Button>
              </div>
            </div>

            <Separator />

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <span className="truncate font-mono">{lastDeploy.liveUrl}</span>
              <span className="tabular-nums">
                Est. {lastDeploy.estimatedMonthlyUsd.total}/mo (provider{" "}
                {lastDeploy.estimatedMonthlyUsd.provider} + markup{" "}
                {lastDeploy.estimatedMonthlyUsd.markup})
              </span>
            </div>

            {lastDeploy.logs.length > 0 && (
              <pre className="max-h-40 overflow-y-auto rounded-md bg-background p-2.5 font-mono text-xs text-muted-foreground">
                {lastDeploy.logs.join("\n")}
              </pre>
            )}
          </div>
        )}
      </Card>
    </div>
  );
}
