import { useState } from "react";
import type { VibeCloudBackendCapability } from "@repo/contracts";
import {
  ArrowUpRight,
  Check,
  ChevronRight,
  CloudUpload,
  Copy,
  Database,
  Download,
  ExternalLink,
  GitBranch,
  Globe,
  Layers,
  Lock,
  Play,
  RefreshCw,
  Rocket,
  Terminal,
} from "lucide-react";
import {
  Alert,
  Button,
  Input,
  Label,
  NativeDialog,
  Select,
  Separator,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
} from "@repo/ui";
import {
  buildSlopHandoffPrompt,
  detectProjectStack,
  SLOP_AGENT_OPTIONS,
  SLOP_TECH_URL,
} from "../lib/slop-handoff.ts";
import type { PlatformSnapshot, PlatformStore, PublishModalTab } from "../state/platform-store.ts";

export interface PublishDialogProps {
  readonly snapshot: PlatformSnapshot;
  readonly store: PlatformStore;
}

const DEFAULT_SQL_MIGRATION = `create table if not exists public.items (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  status text not null default 'open',
  created_at timestamptz not null default now()
);`;

const MANAGED_BACKEND_PILLS: readonly {
  readonly id: VibeCloudBackendCapability;
  readonly label: string;
}[] = [
  { id: "db_auth", label: "Database & Auth" },
  { id: "storage", label: "R2 Storage" },
  { id: "ai_gateway", label: "AI Gateway · 20%" },
  { id: "billing", label: "App Checkout" },
];

function formatUsdCents(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

function defaultProjectSlug(title: string | undefined): string {
  return (
    (title ?? "vibecel-app")
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32) || "vibecel-app"
  );
}

interface VibeCloudManagedBackendCardProps {
  readonly snapshot: PlatformSnapshot;
  readonly store: PlatformStore;
  readonly projectSlug: string;
}

function VibeCloudManagedBackendCard({
  snapshot,
  store,
  projectSlug,
}: VibeCloudManagedBackendCardProps) {
  const vibe = snapshot.cloud.vibecloud;
  const overview = vibe.backendOverview ?? vibe.backend?.overview ?? null;
  const isProvisioned = Boolean(vibe.backend || overview?.provisioned);
  const syncedVarCount = Object.keys(snapshot.envVars).filter((key) =>
    key.startsWith("VIBECLOUD_"),
  ).length;
  const keyHint = vibe.backend?.keyHint ?? overview?.keyHint ?? null;

  return (
    <section
      aria-label="Managed Backend"
      className="flex flex-col gap-3 rounded-xl border border-border bg-card p-3.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Layers className="size-3.5 text-muted-foreground" aria-hidden="true" />
          <span className="text-xs font-medium text-foreground">Managed Backend</span>
          <span className="text-xs text-muted-foreground">
            {isProvisioned
              ? `· ${overview?.mode === "live" ? "Live" : "Sandbox"}`
              : "· Zero external setup"}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          {isProvisioned && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={vibe.backendBusy}
              onClick={() => void store.refreshVibeCloudBackendOverview()}
              aria-label="Refresh backend overview"
              className="h-7 px-2 text-xs text-muted-foreground"
            >
              <RefreshCw className="size-3" aria-hidden="true" />
            </Button>
          )}
          <Button
            type="button"
            variant={isProvisioned ? "outline" : "secondary"}
            size="sm"
            loading={vibe.backendBusy}
            disabled={vibe.backendCapabilities.length === 0}
            onClick={() => void store.provisionVibeCloudBackend(projectSlug)}
            className="h-7 px-2.5 text-xs"
          >
            {isProvisioned ? (
              <>
                <Check className="size-3" aria-hidden="true" />
                <span>Re-sync Backend</span>
              </>
            ) : (
              <span>Enable Backend</span>
            )}
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Managed Backend capabilities">
        {MANAGED_BACKEND_PILLS.map((pill) => {
          const active = vibe.backendCapabilities.includes(pill.id);
          return (
            <button
              key={pill.id}
              type="button"
              aria-pressed={active}
              onClick={() => store.toggleVibeCloudCapability(pill.id)}
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
                active
                  ? "border-foreground/30 bg-foreground text-background"
                  : "border-border bg-background text-muted-foreground hover:text-foreground"
              }`}
            >
              <span>{pill.label}</span>
            </button>
          );
        })}
      </div>

      {vibe.backendError && <Alert variant="destructive">{vibe.backendError}</Alert>}

      {overview && (
        <div className="flex flex-col gap-2.5 border-t border-border pt-3 text-xs">
          <div className="grid grid-cols-2 gap-2">
            <div className="flex flex-col gap-0.5 rounded-lg border border-border bg-background px-2.5 py-2">
              <span className="text-muted-foreground">Tables</span>
              <span className="font-mono font-medium text-foreground tabular-nums">
                {overview.tables.length} · {overview.totalRows} rows
              </span>
            </div>
            <div className="flex flex-col gap-0.5 rounded-lg border border-border bg-background px-2.5 py-2">
              <span className="text-muted-foreground">Users</span>
              <span className="font-mono font-medium text-foreground tabular-nums">
                {overview.userCount} · {overview.storageObjectCount} R2
              </span>
            </div>
            <div className="flex flex-col gap-0.5 rounded-lg border border-border bg-background px-2.5 py-2">
              <span className="text-muted-foreground">AI Spend</span>
              <span className="font-mono font-medium text-foreground tabular-nums">
                {formatUsdCents(overview.aiUsage.providerCents)} +{" "}
                {formatUsdCents(overview.aiUsage.markupCents)} ={" "}
                {formatUsdCents(overview.aiUsage.totalCents)}
              </span>
            </div>
            <div className="flex flex-col gap-0.5 rounded-lg border border-border bg-background px-2.5 py-2">
              <span className="text-muted-foreground">Checkout</span>
              <span className="font-mono font-medium text-foreground tabular-nums">
                {overview.billing.plans.length} plans ·{" "}
                {formatUsdCents(overview.billing.revenueCents)}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-muted-foreground">
            <span>
              {syncedVarCount > 0
                ? `${String(syncedVarCount)} VIBECLOUD_* vars synced to .env.local`
                : "VIBECLOUD_* env vars ready"}
            </span>
            {keyHint && <span>Key {keyHint}</span>}
          </div>
        </div>
      )}

      {!overview && vibe.backendEnabled && vibe.backendCapabilities.length > 0 && (
        <p className="text-xs text-muted-foreground">
          Publishing auto-provisions selected capabilities and syncs <span className="font-mono text-foreground">.env.local</span>.
        </p>
      )}
    </section>
  );
}

function VibeCloudSelfHostSection({
  snapshot,
  store,
  storedConn,
  apiUrl,
  token,
  onApiUrlChange,
  onTokenChange,
}: {
  readonly snapshot: PlatformSnapshot;
  readonly store: PlatformStore;
  readonly storedConn: PlatformSnapshot["cloud"]["vibecloud"]["connection"];
  readonly apiUrl: string;
  readonly token: string;
  readonly onApiUrlChange: (value: string) => void;
  readonly onTokenChange: (value: string) => void;
}) {
  const vibe = snapshot.cloud.vibecloud;

  return (
    <div className="flex flex-col gap-4">
      <section className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs">
            <span className="size-2 rounded-full bg-muted-foreground" />
            <span className="font-medium text-foreground">Self-hosted VibeCloud not connected</span>
          </div>
          <Button variant="outline" size="sm" asChild className="h-7 px-2.5 text-xs">
            <a
              href="https://github.com/lalalune/vibecloud"
              target="_blank"
              rel="noopener noreferrer"
            >
              <span>Self-host VibeCloud</span>
              <ExternalLink className="size-3" aria-hidden="true" />
            </a>
          </Button>
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">
          Direct VibeCloud hosting requires a reachable VibeCloud control plane. Enter your
          self-hosted VibeCloud API URL below to connect, or ship immediately via Vercel, Supabase,
          or Export ZIP.
        </p>
      </section>

      {vibe.deployError && <Alert variant="destructive">{vibe.deployError}</Alert>}

      <section className="rounded-xl border border-border/80 bg-muted/20 p-3.5 text-xs">
        <p className="font-medium text-foreground">Connect Custom VibeCloud Server</p>
        <form
          className="mt-3 flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const trimmedUrl = apiUrl.trim();
            if (!trimmedUrl) return;
            const trimmedToken = token.trim();
            void store.connectVibeCloud({
              apiUrl: trimmedUrl,
              ...(trimmedToken ? { token: trimmedToken } : {}),
            });
            onTokenChange("");
          }}
        >
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <Input
              id="vibecloud-selfhost-url"
              name="vibeCloudApiUrl"
              aria-label="VibeCloud API URL"
              placeholder="https://vibecloud.yourdomain.com"
              value={apiUrl}
              onChange={(event) => onApiUrlChange(event.target.value)}
              className="h-8 font-mono text-xs"
            />
            <Input
              id="vibecloud-selfhost-token"
              name="vibeCloudToken"
              type="password"
              aria-label="VibeCloud API Token"
              placeholder="Optional token (encrypted server-side)"
              value={token}
              onChange={(event) => onTokenChange(event.target.value)}
              className="h-8 text-xs"
            />
          </div>
          <div className="flex items-center justify-end gap-2">
            {storedConn && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={vibe.busy}
                onClick={() => void store.disconnectVibeCloud()}
                className="h-7 text-xs"
              >
                Disconnect
              </Button>
            )}
            <Button
              type="submit"
              variant="outline"
              size="sm"
              loading={vibe.busy}
              disabled={!apiUrl.trim()}
              className="h-7 text-xs"
            >
              Save &amp; Verify Server
            </Button>
          </div>
        </form>
      </section>
    </div>
  );
}

function VibeCloudPrimaryTab({ snapshot, store }: PublishDialogProps) {
  const { cloud, activeWorkspace } = snapshot;
  const vibe = cloud.vibecloud;
  const probe = vibe.status;
  const storedConn =
    vibe.connection ?? cloud.connections.find((c) => c.provider === "vibecloud" && c.connected) ?? null;

  const [projectName, setProjectName] = useState(() => defaultProjectSlug(activeWorkspace?.title));
  const [apiUrl, setApiUrl] = useState(() =>
    probe?.reachable && probe.apiUrl ? probe.apiUrl : snapshot.auth.isDemo ? "http://127.0.0.1:4326" : "",
  );
  const [token, setToken] = useState("");

  const isLive = Boolean(probe?.reachable && probe.mode === "live");
  const vibeCloudUnavailable = !snapshot.auth.isDemo && !isLive;
  const cacheQuotaGb = probe?.cacheQuotaGb ?? 20;
  const estimate = vibe.lastDeploy?.estimatedMonthlyUsd ?? {
    provider: "$0.10",
    markup: "$0.02",
    total: "$0.12",
  };
  const lastDeploy = vibe.lastDeploy;

  if (vibeCloudUnavailable) {
    return (
      <VibeCloudSelfHostSection
        snapshot={snapshot}
        store={store}
        storedConn={storedConn}
        apiUrl={apiUrl}
        token={token}
        onApiUrlChange={setApiUrl}
        onTokenChange={setToken}
      />
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <Label htmlFor="publish-slug-input" className="text-xs text-muted-foreground">
          App slug
        </Label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input
            id="publish-slug-input"
            name="vibeCloudSlug"
            value={projectName}
            onChange={(event) => setProjectName(event.target.value)}
            placeholder="my-vibecel-app"
            className="font-mono text-xs"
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
            className="shrink-0 px-4"
          >
            <CloudUpload className="size-3.5" aria-hidden="true" />
            <span>Publish to VibeCloud</span>
          </Button>
        </div>
      </div>

      <VibeCloudManagedBackendCard
        snapshot={snapshot}
        store={store}
        projectSlug={projectName.trim() || defaultProjectSlug(activeWorkspace?.title)}
      />

      <details className="group rounded-xl border border-border bg-card px-3.5 py-2.5 text-xs">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-muted-foreground transition-colors hover:text-foreground">
          <span className="inline-flex items-center gap-2">
            <span className={`size-2 rounded-full ${isLive ? "bg-ok" : "bg-muted-foreground"}`} />
            <span className="font-medium text-foreground">
              {isLive ? "VibeCloud ready" : "VibeCloud sandbox"}
            </span>
            <span>· ~{estimate.total}/mo ($0 in browser)</span>
          </span>
          <ChevronRight
            className="size-3.5 transition-transform group-open:rotate-90"
            aria-hidden="true"
          />
        </summary>
        <div className="mt-2.5 flex flex-col gap-1.5 border-t border-border pt-2.5 text-muted-foreground">
          <div className="flex items-center justify-between gap-2 font-mono tabular-nums">
            <span>Hosting estimate</span>
            <span>
              Provider {estimate.provider} + 20% {estimate.markup} = {estimate.total}/mo
            </span>
          </div>
          <div className="flex items-center justify-between gap-2 font-mono">
            <span>Build cache</span>
            <span>R2 Turbo Cache v8 · {cacheQuotaGb} GB</span>
          </div>
          {probe?.apiUrl && (
            <div className="flex items-center justify-between gap-2 font-mono">
              <span>Endpoint</span>
              <span className="truncate">{probe.apiUrl}</span>
            </div>
          )}
        </div>
      </details>

      {vibe.deployError && <Alert variant="destructive">{vibe.deployError}</Alert>}

      {lastDeploy && (
        <div className="flex flex-col gap-3 rounded-xl border border-border bg-card p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs">
              <span className="size-2 rounded-full bg-ok" />
              <span className="font-medium text-foreground">
                {lastDeploy.mode === "live" ? "Live on VibeCloud" : "Sandbox preview ready"}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <Button variant="primary" size="sm" asChild className="h-7 px-2.5 text-xs">
                <a href={lastDeploy.liveUrl} target="_blank" rel="noopener noreferrer">
                  <span>Open Live App</span>
                  <ExternalLink className="size-3" aria-hidden="true" />
                </a>
              </Button>
              <Button variant="outline" size="sm" asChild className="h-7 px-2.5 text-xs">
                <a href={lastDeploy.dashboardUrl} target="_blank" rel="noopener noreferrer">
                  <span>Dashboard</span>
                  <ExternalLink className="size-3" aria-hidden="true" />
                </a>
              </Button>
            </div>
          </div>
          <p className="truncate font-mono text-xs text-muted-foreground">{lastDeploy.liveUrl}</p>
          {lastDeploy.logs.length > 0 && (
            <details className="text-xs">
              <summary className="cursor-pointer text-muted-foreground hover:text-foreground">
                Build logs ({lastDeploy.logs.length})
              </summary>
              <pre className="mt-2 max-h-36 overflow-y-auto rounded-lg border border-border bg-muted/40 p-2.5 font-mono text-xs text-muted-foreground">
                {lastDeploy.logs.join("\n")}
              </pre>
            </details>
          )}
        </div>
      )}

      <details className="group rounded-xl border border-border/80 bg-muted/20 px-3.5 py-2.5 text-xs">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-muted-foreground transition-colors hover:text-foreground">
          <span>Custom Server / Token</span>
          <ChevronRight
            className="size-3.5 transition-transform group-open:rotate-90"
            aria-hidden="true"
          />
        </summary>
        <form
          className="mt-3 flex flex-col gap-2 border-t border-border pt-3"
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
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <Input
              id="vibecloud-custom-url"
              name="vibeCloudCustomApiUrl"
              aria-label="VibeCloud API URL"
              placeholder="http://127.0.0.1:4326"
              value={apiUrl}
              onChange={(event) => setApiUrl(event.target.value)}
              className="h-8 font-mono text-xs"
            />
            <Input
              id="vibecloud-custom-token"
              name="vibeCloudCustomToken"
              type="password"
              aria-label="VibeCloud API Token"
              placeholder="Optional token (encrypted server-side)"
              value={token}
              onChange={(event) => setToken(event.target.value)}
              className="h-8 text-xs"
            />
          </div>
          <div className="flex items-center justify-end gap-2">
            {storedConn && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={vibe.busy}
                onClick={() => void store.disconnectVibeCloud()}
                className="h-7 text-xs"
              >
                Disconnect
              </Button>
            )}
            <Button type="submit" variant="outline" size="sm" loading={vibe.busy} className="h-7 text-xs">
              {storedConn ? "Update connection" : "Save connection"}
            </Button>
          </div>
        </form>
      </details>
    </div>
  );
}

function TokenHint({ service, href }: { readonly service: string; readonly href: string }) {
  return (
    <p className="text-xs text-muted-foreground">
      This uses your own {service} account.{" "}
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="text-foreground underline underline-offset-4"
      >
        Create an access token on {service}
      </a>
      , then paste it above.
    </p>
  );
}

function VercelDeploySection({ snapshot, store }: PublishDialogProps) {
  const { cloud, activeWorkspace } = snapshot;
  const vercelConn = cloud.connections.find((c) => c.provider === "vercel" && c.connected);
  const [vercelToken, setVercelToken] = useState("");
  const [vercelProjectName, setVercelProjectName] = useState(() =>
    defaultProjectSlug(activeWorkspace?.title),
  );

  return (
    <section className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-medium text-foreground">
          <Rocket className="size-4 text-muted-foreground" aria-hidden="true" />
          <span>Vercel</span>
        </div>
        <span className="text-xs text-muted-foreground">
          {vercelConn ? vercelConn.accountLabel : cloud.demoMode ? "Sandbox" : "Not connected"}
        </span>
      </div>

      {!vercelConn ? (
        <>
          <form
            className="flex flex-col gap-2 sm:flex-row"
            onSubmit={(event) => {
              event.preventDefault();
              if (!vercelToken.trim()) return;
              void store.connectVercel(vercelToken.trim());
              setVercelToken("");
            }}
          >
            <Input
              id="vercel-api-token"
              name="vercelToken"
              type="password"
              aria-label="Vercel API Token"
              placeholder="Vercel token (encrypted server-side)"
              value={vercelToken}
              onChange={(event) => setVercelToken(event.target.value)}
              className="h-8 text-xs"
            />
            <Button type="submit" variant="outline" size="sm" loading={cloud.busy} disabled={!vercelToken.trim()}>
              Connect
            </Button>
          </form>
          <TokenHint service="Vercel" href="https://vercel.com/account/settings/tokens" />
        </>
      ) : (
        <div className="flex justify-end">
          <Button variant="ghost" size="sm" onClick={() => void store.disconnectVercel()}>
            Disconnect
          </Button>
        </div>
      )}

      <div className="flex flex-col gap-2 sm:flex-row">
        <Input
          id="vercel-project-name"
          name="vercelProjectName"
          aria-label="Vercel project name"
          value={vercelProjectName}
          onChange={(event) => setVercelProjectName(event.target.value)}
          placeholder="my-vibecel-app"
          className="h-8 font-mono text-xs"
        />
        <Button
          variant="primary"
          size="sm"
          loading={cloud.busy}
          disabled={!vercelConn && !cloud.demoMode}
          onClick={() => void store.deployToVercel(vercelProjectName.trim() || "vibecel-app")}
          className="h-8 shrink-0 text-xs"
        >
          Deploy to Vercel
        </Button>
      </div>

      {cloud.deployStatus && (
        <div className="flex flex-col gap-2 rounded-lg border border-border bg-muted/30 p-3 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-foreground">Status: {cloud.deployStatus}</span>
            {cloud.liveUrl && (
              <a
                href={cloud.liveUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-foreground underline underline-offset-4"
              >
                <span>Open</span>
                <ExternalLink className="size-3" aria-hidden="true" />
              </a>
            )}
          </div>
          {cloud.deployError && <Alert variant="destructive">{cloud.deployError}</Alert>}
        </div>
      )}
    </section>
  );
}

function GitHubPushSection({ snapshot, store }: PublishDialogProps) {
  const { cloud, activeWorkspace } = snapshot;
  const github = cloud.github;
  const [githubToken, setGithubToken] = useState("");
  const [repoName, setRepoName] = useState(() => defaultProjectSlug(activeWorkspace?.title));
  const [isPrivate, setIsPrivate] = useState(true);

  return (
    <section className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-medium text-foreground">
          <GitBranch className="size-4 text-muted-foreground" aria-hidden="true" />
          <span>GitHub</span>
        </div>
        <span className="text-xs text-muted-foreground">
          {github.connected ? (github.accountLabel ?? "Connected") : "Not connected"}
        </span>
      </div>

      {!github.connected ? (
        <>
          <form
            className="flex flex-col gap-2 sm:flex-row"
            onSubmit={(event) => {
              event.preventDefault();
              const trimmed = githubToken.trim();
              if (!trimmed) return;
              void store.connectGitHub(trimmed);
              setGithubToken("");
            }}
          >
            <Input
              id="publish-github-token"
              name="githubToken"
              type="password"
              aria-label="GitHub Personal Access Token"
              placeholder="ghp_... (repo scope PAT, encrypted server-side)"
              value={githubToken}
              onChange={(event) => setGithubToken(event.target.value)}
              className="h-8 text-xs"
            />
            <Button
              type="submit"
              variant="outline"
              size="sm"
              loading={github.busy}
              disabled={!githubToken.trim()}
              className="h-8 shrink-0 text-xs"
            >
              Connect GitHub
            </Button>
          </form>
          <TokenHint service="GitHub" href="https://github.com/settings/tokens/new?scopes=repo&description=vibecel" />
        </>
      ) : (
        <div className="flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-mono text-muted-foreground">
              {github.accountLabel ?? "Connected account"}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={github.busy}
              onClick={() => void store.disconnectGitHub()}
              className="h-7 text-xs"
            >
              Disconnect
            </Button>
          </div>
          <form
            className="flex flex-col gap-2 sm:flex-row"
            onSubmit={(event) => {
              event.preventDefault();
              void store.pushToGitHub({
                repoName: repoName.trim() || defaultProjectSlug(activeWorkspace?.title),
                isPrivate,
              });
            }}
          >
            <Input
              id="publish-github-repo"
              name="githubRepo"
              aria-label="GitHub repository name"
              placeholder="my-vibecel-app"
              value={repoName}
              onChange={(event) => setRepoName(event.target.value)}
              className="h-8 font-mono text-xs"
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-pressed={isPrivate}
              onClick={() => setIsPrivate((prev) => !prev)}
              className="h-8 shrink-0 gap-1.5 text-xs"
            >
              {isPrivate ? (
                <>
                  <Lock className="size-3" aria-hidden="true" />
                  <span>Private</span>
                </>
              ) : (
                <>
                  <Globe className="size-3" aria-hidden="true" />
                  <span>Public</span>
                </>
              )}
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              loading={github.busy}
              className="h-8 shrink-0 text-xs"
            >
              Push to GitHub
            </Button>
          </form>
        </div>
      )}

      {github.error && <Alert variant="destructive">{github.error}</Alert>}

      {github.lastPush && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs">
          <span className="font-mono text-foreground">
            {String(github.lastPush.filesPushed)} files pushed · {github.lastPush.branch}
          </span>
          <a
            href={github.lastPush.repoUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 font-mono text-foreground underline underline-offset-4"
          >
            <span>{github.lastPush.repoFullName}</span>
            <ExternalLink className="size-3" aria-hidden="true" />
          </a>
        </div>
      )}
    </section>
  );
}

function SupabaseSection({ snapshot, store }: PublishDialogProps) {
  const { cloud, activeWorkspace } = snapshot;
  const supabaseConn = cloud.connections.find((c) => c.provider === "supabase" && c.connected);

  const [supabaseToken, setSupabaseToken] = useState("");
  const [newDbName, setNewDbName] = useState(() => defaultProjectSlug(activeWorkspace?.title));
  const [newDbRegion, setNewDbRegion] = useState("us-east-1");
  const [migrationSql, setMigrationSql] = useState(DEFAULT_SQL_MIGRATION);
  const [migrationConfirmed, setMigrationConfirmed] = useState(false);

  return (
    <section className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-medium text-foreground">
          <Database className="size-4 text-muted-foreground" aria-hidden="true" />
          <span>Supabase</span>
        </div>
        <span className="text-xs text-muted-foreground">
          {supabaseConn ? supabaseConn.accountLabel : cloud.demoMode ? "Sandbox" : "Not connected"}
        </span>
      </div>

      {!supabaseConn ? (
        <>
          <form
            className="flex flex-col gap-2 sm:flex-row"
            onSubmit={(event) => {
              event.preventDefault();
              if (!supabaseToken.trim()) return;
              void store.connectSupabase(supabaseToken.trim());
              setSupabaseToken("");
            }}
          >
            <Input
              id="supabase-api-token"
              name="supabaseToken"
              type="password"
              aria-label="Supabase Personal Access Token"
              placeholder="sbp_... (encrypted server-side)"
              value={supabaseToken}
              onChange={(event) => setSupabaseToken(event.target.value)}
              className="h-8 text-xs"
            />
            <Button type="submit" variant="outline" size="sm" loading={cloud.busy} disabled={!supabaseToken.trim()}>
              Connect
            </Button>
          </form>
          <TokenHint service="Supabase" href="https://supabase.com/dashboard/account/tokens" />
        </>
      ) : (
        <div className="flex justify-end">
          <Button variant="ghost" size="sm" onClick={() => void store.disconnectSupabase()}>
            Disconnect
          </Button>
        </div>
      )}

      {cloud.supabaseProjects.length > 0 && (
        <ul className="flex flex-col gap-1.5">
          {cloud.supabaseProjects.map((project) => {
            const isBound = cloud.activeDbBinding?.projectId === project.id;
            return (
              <li
                key={project.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-background px-3 py-2 text-xs"
              >
                <div className="flex flex-col">
                  <span className="font-medium text-foreground">{project.name}</span>
                  <span className="font-mono text-muted-foreground">
                    {project.id} · {project.region}
                  </span>
                </div>
                <Button
                  variant={isBound ? "secondary" : "outline"}
                  size="sm"
                  loading={cloud.busy}
                  onClick={() => void store.bindSupabase(project.id)}
                  className="h-7 text-xs"
                >
                  {isBound ? "Synced" : "Bind .env.local"}
                </Button>
              </li>
            );
          })}
        </ul>
      )}

      <form
        className="grid gap-2 sm:grid-cols-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!newDbName.trim()) return;
          void store.provisionSupabase(newDbName.trim(), newDbRegion);
        }}
      >
        <Input
          id="supabase-new-db-name"
          name="supabaseProjectName"
          aria-label="New Supabase project name"
          placeholder="new-project-name"
          value={newDbName}
          onChange={(event) => setNewDbName(event.target.value)}
          className="h-8 text-xs"
        />
        <Select
          id="supabase-new-db-region"
          name="supabaseRegion"
          aria-label="Database region"
          value={newDbRegion}
          onChange={(event) => setNewDbRegion(event.target.value)}
        >
          <option value="us-east-1">us-east-1</option>
          <option value="us-west-1">us-west-1</option>
          <option value="eu-central-1">eu-central-1</option>
          <option value="ap-southeast-1">ap-southeast-1</option>
        </Select>
        <Button
          type="submit"
          variant="outline"
          size="sm"
          loading={cloud.busy}
          disabled={!supabaseConn && !cloud.demoMode}
          className="h-8 text-xs"
        >
          Provision DB
        </Button>
      </form>

      {cloud.activeDbBinding && (
        <div className="flex flex-col gap-2 border-t border-border pt-3">
          <Label htmlFor="sql-migration-editor" className="text-xs text-muted-foreground">
            SQL migration ({cloud.activeDbBinding.projectName})
          </Label>
          <Textarea
            id="sql-migration-editor"
            name="sqlMigration"
            rows={4}
            value={migrationSql}
            onChange={(event) => {
              setMigrationSql(event.target.value);
              setMigrationConfirmed(false);
            }}
            className="font-mono text-xs"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setMigrationConfirmed((prev) => !prev)}
              className="h-7 text-xs"
            >
              {migrationConfirmed ? "Confirmed" : "Confirm SQL"}
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={!migrationConfirmed || !migrationSql.trim()}
              loading={cloud.busy}
              onClick={() =>
                void store.applyMigrations([
                  { name: `migration_${Date.now()}.sql`, sql: migrationSql },
                ])
              }
              className="h-7 text-xs"
            >
              <Play className="size-3" aria-hidden="true" />
              <span>Apply migration</span>
            </Button>
          </div>
          {cloud.migrationResult && (
            <Alert variant={cloud.migrationResult.error ? "destructive" : "ok"}>
              {cloud.migrationResult.error
                ? cloud.migrationResult.error
                : `Applied: ${cloud.migrationResult.applied.join(", ")}`}
            </Alert>
          )}
        </div>
      )}
    </section>
  );
}

function IntegrationsSecondaryTab({ snapshot, store }: PublishDialogProps) {
  return (
    <div className="flex flex-col gap-4">
      <VercelDeploySection snapshot={snapshot} store={store} />
      <GitHubPushSection snapshot={snapshot} store={store} />
      <SupabaseSection snapshot={snapshot} store={store} />

      <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-4">
        <div className="flex flex-col gap-0.5">
          <div className="flex items-center gap-2 text-sm font-medium text-foreground">
            <Download className="size-4 text-muted-foreground" aria-hidden="true" />
            <span>Export Runnable ZIP</span>
          </div>
          <p className="text-xs text-muted-foreground">
            Download the complete workspace archive to run locally or push to GitHub.
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void store.exportWorkspaceZip()}
          className="h-8 shrink-0 text-xs"
        >
          <Download className="size-3.5" aria-hidden="true" />
          <span>Export ZIP</span>
        </Button>
      </section>

      <Separator />

      <SlopTechHandoffSection snapshot={snapshot} store={store} />
    </div>
  );
}

function SlopTechHandoffSection({ snapshot, store }: PublishDialogProps) {
  const [feedback, setFeedback] = useState<string | null>(null);
  const title = snapshot.activeWorkspace?.title ?? "Vibecel App";
  const fileCount = Object.keys(snapshot.files).length;
  const stack = detectProjectStack(snapshot.files);
  const githubRepoUrl = snapshot.cloud.github.lastPush?.repoUrl ?? null;

  const copyPromptToClipboard = (promptText: string) => {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(promptText).catch(() => undefined);
    }
  };

  const handleOpenInSlop = () => {
    const promptText = buildSlopHandoffPrompt({
      title,
      files: snapshot.files,
      githubRepoUrl,
    });
    copyPromptToClipboard(promptText);
    setFeedback("Copied handoff prompt!");
    if (typeof window !== "undefined") {
      window.open(SLOP_TECH_URL, "_blank", "noopener,noreferrer");
    }
  };

  const handleCopyForAgent = (agentLabel: string) => {
    const promptText = buildSlopHandoffPrompt({
      title,
      files: snapshot.files,
      githubRepoUrl,
      agentName: agentLabel,
    });
    copyPromptToClipboard(promptText);
    setFeedback(`Copied prompt for ${agentLabel}!`);
  };

  return (
    <section
      aria-label="Ship on slop.tech"
      className="flex flex-col gap-3.5 rounded-xl border border-border bg-card p-4 shadow-panel"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-semibold tracking-tight text-foreground">
          <span className="inline-flex size-7 items-center justify-center rounded-lg border border-border bg-surface-elevated shadow-control">
            <Terminal className="size-3.5 text-foreground" aria-hidden="true" />
          </span>
          <span>Ship on slop.tech</span>
        </div>
        <span className="rounded-md border border-border bg-surface-chrome px-2 py-0.5 font-mono text-[11px] text-muted-foreground tabular-nums">
          {stack.slice(0, 3).join(" · ")} · {String(fileCount)} {fileCount === 1 ? "file" : "files"}
        </span>
      </div>

      <p className="text-xs leading-relaxed text-muted-foreground">
        Ready for cloud sandboxes, CI checks, production Cloudflare hosting, or iOS/Android builds?
        Hand your project straight to slop.tech.
      </p>

      {!githubRepoUrl && (
        <p className="text-xs leading-relaxed text-muted-foreground">
          slop.tech reads your code from a public GitHub repository, not from a ZIP. Send it to GitHub first.
        </p>
      )}

      {githubRepoUrl && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-surface-chrome/80 px-3 py-2 text-xs shadow-inset">
          <span className="text-muted-foreground">GitHub repo included in handoff</span>
          <a
            href={githubRepoUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 font-mono text-foreground underline underline-offset-4"
          >
            <span>{snapshot.cloud.github.lastPush?.repoFullName ?? githubRepoUrl}</span>
            <ExternalLink className="size-3" aria-hidden="true" />
          </a>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="primary"
          size="sm"
          onClick={handleOpenInSlop}
          className="h-8 gap-1.5 rounded-lg px-3.5 text-xs shadow-control"
        >
          <span>Open in slop.tech</span>
          <ArrowUpRight className="size-3.5" aria-hidden="true" />
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void store.exportWorkspaceZip()}
          className="h-8 gap-1.5 rounded-lg bg-surface-elevated px-3 text-xs shadow-control"
        >
          <Download className="size-3.5" aria-hidden="true" />
          <span>Download ZIP</span>
        </Button>
        {feedback && (
          <span
            role="status"
            aria-live="polite"
            className="inline-flex items-center gap-1 font-mono text-xs text-ok"
          >
            <Check className="size-3.5" aria-hidden="true" />
            <span>{feedback}</span>
          </span>
        )}
      </div>

      <div className="flex flex-col gap-2 border-t border-border/80 pt-3">
        <span className="font-mono text-[10px] font-medium uppercase tracking-widest text-muted-foreground">
          Open in your agent
        </span>
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Open in your agent">
          {SLOP_AGENT_OPTIONS.map((agent) => (
            <button
              key={agent.id}
              type="button"
              onClick={() => handleCopyForAgent(agent.label)}
              className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border bg-surface-elevated px-3 text-xs font-medium text-foreground shadow-control transition-colors hover:border-input hover:bg-accent"
            >
              <Copy className="size-3 text-muted-foreground" aria-hidden="true" />
              <span>{agent.label}</span>
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}

function UserOwnedPublishView({ snapshot, store }: PublishDialogProps) {
  const activeTab = snapshot.publishTab;

  return (
    <div className="flex flex-col gap-4">
      <Tabs
        value={activeTab}
        onValueChange={(value) => store.setPublishTab(value as PublishModalTab)}
        className="flex flex-col gap-4"
      >
        <TabsList className="h-auto w-fit max-w-full flex-wrap">
          <TabsTrigger value="zip" className="gap-1.5 text-xs">
            <Download className="size-3.5" aria-hidden="true" />
            <span>Download ZIP</span>
          </TabsTrigger>
          <TabsTrigger value="github" className="gap-1.5 text-xs">
            <GitBranch className="size-3.5" aria-hidden="true" />
            <span>GitHub</span>
          </TabsTrigger>
          <TabsTrigger value="vercel" className="gap-1.5 text-xs">
            <Rocket className="size-3.5" aria-hidden="true" />
            <span>Vercel</span>
          </TabsTrigger>
          <TabsTrigger value="supabase" className="gap-1.5 text-xs">
            <Database className="size-3.5" aria-hidden="true" />
            <span>Supabase</span>
          </TabsTrigger>
          <TabsTrigger value="slop" className="gap-1.5 text-xs">
            <ArrowUpRight className="size-3.5" aria-hidden="true" />
            <span>slop.tech</span>
          </TabsTrigger>
        </TabsList>

        <TabsContent value="zip">
          <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-4 shadow-panel">
            <div className="flex flex-col gap-0.5">
              <div className="flex items-center gap-2 text-sm font-semibold tracking-tight text-foreground">
                <Download className="size-4 text-muted-foreground" aria-hidden="true" />
                <span>Download runnable ZIP</span>
              </div>
              <p className="text-xs text-muted-foreground">
                Save all project files locally to run or deploy anywhere.
              </p>
            </div>
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={() => void store.exportWorkspaceZip()}
              className="h-8 shrink-0 text-xs shadow-control"
            >
              <Download className="size-3.5" aria-hidden="true" />
              <span>Download ZIP</span>
            </Button>
          </section>
        </TabsContent>

        <TabsContent value="github">
          <GitHubPushSection snapshot={snapshot} store={store} />
        </TabsContent>

        <TabsContent value="vercel">
          <VercelDeploySection snapshot={snapshot} store={store} />
        </TabsContent>

        <TabsContent value="supabase">
          <SupabaseSection snapshot={snapshot} store={store} />
        </TabsContent>

        <TabsContent value="slop">
          <SlopTechHandoffSection snapshot={snapshot} store={store} />
        </TabsContent>
      </Tabs>

      {activeTab !== "slop" && (
        <section className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-surface-chrome/90 px-4 py-3 text-xs shadow-panel">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Terminal className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="font-semibold text-foreground">Ship on slop.tech</span>
            <span className="text-muted-foreground">
              Cloud sandboxes, CI checks, Cloudflare hosting &amp; mobile builds
            </span>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => store.setPublishTab("slop")}
            className="h-7 shrink-0 gap-1 bg-surface-elevated px-2.5 text-xs shadow-control"
          >
            <span>Hand off</span>
            <ArrowUpRight className="size-3" aria-hidden="true" />
          </Button>
        </section>
      )}
    </div>
  );
}

export function PublishDialog({ snapshot, store }: PublishDialogProps) {
  const open = snapshot.openModal === "publish";
  const managedProvisioningPaused = snapshot.health?.managedProvisioningEnabled === false;
  const probe = snapshot.cloud.vibecloud.status;
  const isVibeCloudLive = Boolean(probe?.reachable && probe.mode === "live");
  const showVibeCloudFirst = isVibeCloudLive || snapshot.auth.isDemo;

  return (
    <NativeDialog
      open={open}
      onOpenChange={(next) => store.openModal(next ? "publish" : null)}
      title="Publish"
      description={
        managedProvisioningPaused
          ? "Download a ZIP, publish with GitHub, Vercel, or Supabase, or ship on slop.tech."
          : showVibeCloudFirst
            ? "Ship your live workspace to VibeCloud, deploy to Vercel & Supabase, or hand off to slop.tech."
            : "Deploy directly to Vercel, bind Supabase Postgres, export a ZIP, or ship on slop.tech."
      }
      className="w-[min(94vw,44rem)]"
    >
      {managedProvisioningPaused ? (
        <UserOwnedPublishView snapshot={snapshot} store={store} />
      ) : (
        <Tabs
          key={showVibeCloudFirst ? "vc-first" : "deploy-first"}
          defaultValue={showVibeCloudFirst ? "vibecloud" : "integrations"}
          className="flex flex-col gap-4"
        >
          <TabsList className="w-fit">
            {showVibeCloudFirst ? (
              <>
                <TabsTrigger value="vibecloud" className="text-xs">
                  VibeCloud
                </TabsTrigger>
                <TabsTrigger value="integrations" className="text-xs">
                  Vercel · Supabase · ZIP
                </TabsTrigger>
              </>
            ) : (
              <>
                <TabsTrigger value="integrations" className="text-xs">
                  Vercel · Supabase · ZIP
                </TabsTrigger>
                <TabsTrigger value="vibecloud" className="text-xs">
                  VibeCloud (Self-Host)
                </TabsTrigger>
              </>
            )}
          </TabsList>

          <TabsContent value="vibecloud">
            <VibeCloudPrimaryTab snapshot={snapshot} store={store} />
          </TabsContent>

          <TabsContent value="integrations">
            <IntegrationsSecondaryTab snapshot={snapshot} store={store} />
          </TabsContent>
        </Tabs>
      )}
    </NativeDialog>
  );
}
