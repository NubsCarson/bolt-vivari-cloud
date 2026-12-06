import { useState } from "react";
import {
  Bot,
  CheckCircle2,
  CloudUpload,
  Database,
  ExternalLink,
  Layers,
  Play,
  PlugZap,
  Rocket,
  Server,
  Shield,
  Sparkles,
} from "lucide-react";
import {
  Alert,
  Badge,
  Button,
  Card,
  Input,
  Label,
  Select,
  Separator,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
} from "@repo/ui";
import type { PlatformSnapshot, PlatformStore } from "../state/platform-store.ts";
import { VibeCloudTabSection } from "./VibeCloudTabSection.tsx";

export interface CloudPanelProps {
  readonly snapshot: PlatformSnapshot;
  readonly store: PlatformStore;
}

const DEFAULT_SQL_MIGRATION = `create table if not exists public.items (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  status text not null default 'open',
  created_at timestamptz not null default now()
);`;

function SupabaseTabSection({ snapshot, store }: CloudPanelProps) {
  const { cloud, activeWorkspace } = snapshot;
  const supabaseConn = cloud.connections.find((c) => c.provider === "supabase" && c.connected);
  const [supabaseToken, setSupabaseToken] = useState("");
  const [newDbName, setNewDbName] = useState(
    (activeWorkspace?.title ?? "vibecel-app").toLowerCase().replace(/[^a-z0-9-]+/g, "-").slice(0, 28),
  );
  const [newDbRegion, setNewDbRegion] = useState("us-east-1");
  const [migrationSql, setMigrationSql] = useState(DEFAULT_SQL_MIGRATION);
  const [migrationConfirmed, setMigrationConfirmed] = useState(false);

  return (
    <div className="flex flex-col gap-4">
      <Card className="gap-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Database className="size-4 text-primary" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-foreground">Supabase Connection</h2>
          </div>
          <Badge variant={supabaseConn || cloud.demoMode ? "ok" : "outline"}>
            {supabaseConn ? `Connected (${supabaseConn.accountLabel})` : cloud.demoMode ? "Sandbox Active" : "Not Connected"}
          </Badge>
        </div>
        {!supabaseConn ? (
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
              type="password"
              aria-label="Supabase Personal Access Token"
              placeholder="sbp_... (encrypted server-side, never stored in browser)"
              value={supabaseToken}
              onChange={(event) => setSupabaseToken(event.target.value)}
            />
            <Button type="submit" size="sm" loading={cloud.busy} disabled={!supabaseToken.trim()}>
              <PlugZap className="size-3.5" aria-hidden="true" />
              <span>Connect</span>
            </Button>
          </form>
        ) : (
          <div className="flex justify-end">
            <Button variant="outline" size="sm" onClick={() => void store.disconnectSupabase()}>
              Disconnect
            </Button>
          </div>
        )}
      </Card>

      <Card className="gap-3 p-4">
        <h3 className="text-sm font-semibold text-foreground">Projects &amp; Environment Sync</h3>
        {cloud.supabaseProjects.length > 0 && (
          <ul className="flex flex-col gap-2">
            {cloud.supabaseProjects.map((project) => {
              const isBound = cloud.activeDbBinding?.projectId === project.id;
              return (
                <li
                  key={project.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-background px-3 py-2"
                >
                  <div className="flex flex-col">
                    <span className="text-xs font-semibold text-foreground">{project.name}</span>
                    <span className="font-mono text-xs text-muted-foreground">
                      {project.id} · {project.region}
                    </span>
                  </div>
                  <Button
                    variant={isBound ? "secondary" : "primary"}
                    size="sm"
                    loading={cloud.busy}
                    onClick={() => void store.bindSupabase(project.id)}
                  >
                    {isBound ? "Synced to .env.local" : "Bind & Sync Env"}
                  </Button>
                </li>
              );
            })}
          </ul>
        )}

        <Separator />

        <form
          className="grid gap-2 sm:grid-cols-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (!newDbName.trim()) return;
            void store.provisionSupabase(newDbName.trim(), newDbRegion);
          }}
        >
          <Input
            aria-label="New Supabase project name"
            placeholder="new-project-name"
            value={newDbName}
            onChange={(event) => setNewDbName(event.target.value)}
          />
          <Select
            aria-label="Database region"
            value={newDbRegion}
            onChange={(event) => setNewDbRegion(event.target.value)}
          >
            <option value="us-east-1">us-east-1 (N. Virginia)</option>
            <option value="us-west-1">us-west-1 (N. California)</option>
            <option value="eu-central-1">eu-central-1 (Frankfurt)</option>
            <option value="ap-southeast-1">ap-southeast-1 (Singapore)</option>
          </Select>
          <Button type="submit" variant="outline" size="sm" loading={cloud.busy}>
            Quick-Provision DB
          </Button>
        </form>

        {cloud.activeDbBinding && (
          <Alert variant="ok">
            Bound <span className="font-semibold">{cloud.activeDbBinding.projectName}</span>. Injected{" "}
            <span className="font-mono">{Object.keys(cloud.activeDbBinding.publicEnv).join(", ")}</span>{" "}
            into workspace <span className="font-mono">.env.local</span>.
          </Alert>
        )}
      </Card>

      {cloud.activeDbBinding && (
        <Card className="gap-3 p-4">
          <Label htmlFor="sql-migration-editor">SQL Schema Migration (confirm before apply)</Label>
          <Textarea
            id="sql-migration-editor"
            rows={5}
            value={migrationSql}
            onChange={(event) => {
              setMigrationSql(event.target.value);
              setMigrationConfirmed(false);
            }}
            className="font-mono text-xs"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button variant="outline" size="sm" onClick={() => setMigrationConfirmed((prev) => !prev)}>
              {migrationConfirmed ? "Confirmed ✓" : "Review & Confirm SQL"}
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
            >
              <Play className="size-3.5" aria-hidden="true" />
              <span>Apply Migration</span>
            </Button>
          </div>
          {cloud.migrationResult && (
            <Alert variant={cloud.migrationResult.error ? "destructive" : "ok"}>
              {cloud.migrationResult.error
                ? cloud.migrationResult.error
                : `Applied migrations: ${cloud.migrationResult.applied.join(", ")}`}
            </Alert>
          )}
        </Card>
      )}
    </div>
  );
}

function VercelTabSection({ snapshot, store }: CloudPanelProps) {
  const { cloud, activeWorkspace } = snapshot;
  const vercelConn = cloud.connections.find((c) => c.provider === "vercel" && c.connected);
  const [vercelToken, setVercelToken] = useState("");
  const [vercelProjectName, setVercelProjectName] = useState(
    (activeWorkspace?.title ?? "vibecel-app").toLowerCase().replace(/[^a-z0-9-]+/g, "-").slice(0, 32),
  );

  return (
    <div className="flex flex-col gap-4">
      <Card className="gap-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Rocket className="size-4 text-primary" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-foreground">Vercel Deployment</h2>
          </div>
          <Badge variant={vercelConn || cloud.demoMode ? "ok" : "outline"}>
            {vercelConn ? `Connected (${vercelConn.accountLabel})` : cloud.demoMode ? "Sandbox Active" : "Not Connected"}
          </Badge>
        </div>
        {!vercelConn ? (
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
              type="password"
              aria-label="Vercel API Token"
              placeholder="Vercel token (encrypted server-side)"
              value={vercelToken}
              onChange={(event) => setVercelToken(event.target.value)}
            />
            <Button type="submit" size="sm" loading={cloud.busy} disabled={!vercelToken.trim()}>
              Connect
            </Button>
          </form>
        ) : (
          <div className="flex justify-end">
            <Button variant="outline" size="sm" onClick={() => void store.disconnectVercel()}>
              Disconnect
            </Button>
          </div>
        )}
      </Card>

      <Card className="gap-3 p-4">
        <div className="flex flex-col gap-1">
          <Label htmlFor="vercel-project-input">Deploy Live Vivari Snapshot</Label>
          <p className="text-xs text-muted-foreground">
            Auto-detects Vite/Next.js framework, bundles workspace files, and injects synced Supabase
            public env vars.
          </p>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input
            id="vercel-project-input"
            value={vercelProjectName}
            onChange={(event) => setVercelProjectName(event.target.value)}
            placeholder="my-vibecel-app"
          />
          <Button
            variant="primary"
            size="sm"
            loading={cloud.busy}
            onClick={() => void store.deployToVercel(vercelProjectName.trim() || "vibecel-app")}
          >
            <CloudUpload className="size-3.5" aria-hidden="true" />
            <span>Deploy to Vercel</span>
          </Button>
        </div>

        {cloud.deployStatus && (
          <div className="flex flex-col gap-2 rounded-lg border border-border bg-muted/40 p-3">
            <div className="flex items-center justify-between gap-2">
              <Badge
                variant={
                  cloud.deployStatus === "ready"
                    ? "ok"
                    : cloud.deployStatus === "error"
                      ? "destructive"
                      : "info"
                }
              >
                Status: {cloud.deployStatus}
              </Badge>
              {cloud.liveUrl && (
                <Button variant="outline" size="sm" asChild>
                  <a href={cloud.liveUrl} target="_blank" rel="noopener noreferrer">
                    <span>Open Live App</span>
                    <ExternalLink className="size-3.5" aria-hidden="true" />
                  </a>
                </Button>
              )}
            </div>
            {cloud.deployError && <Alert variant="destructive">{cloud.deployError}</Alert>}
            {cloud.deployLogs.length > 0 && (
              <pre className="max-h-40 overflow-y-auto rounded-md bg-background p-2.5 font-mono text-xs text-muted-foreground">
                {cloud.deployLogs.join("\n")}
              </pre>
            )}
          </div>
        )}
      </Card>
    </div>
  );
}

function ElizaRoadmapTabSection() {
  return (
    <Card className="gap-3 p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Sparkles className="size-4 text-primary" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-foreground">
            ElizaOS Runtime + Eliza Cloud Roadmap
          </h2>
        </div>
        <Badge variant="info">Phase 2 Ready</Badge>
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">
        Every workspace is architected behind clean Day-1 TypeScript seams (
        <span className="font-mono">AgentRuntimeAdapter</span> and{" "}
        <span className="font-mono">ManagedCloudAdapter</span>) so graduating from Day-1 OpenRouter +
        Supabase/Vercel to native ElizaOS agents + Eliza Cloud requires zero Studio or UI rewrite.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5 rounded-lg border border-border bg-background p-3">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <Layers className="size-3.5 text-primary" aria-hidden="true" />
            <span>Phase 2A · elizaOS/eliza Runtime</span>
          </div>
          <p className="text-xs text-muted-foreground">
            Maps workspaces to persistent Eliza Rooms &amp; Entities, turns your Personal Context
            Profile into vector memory, and executes Vivari build/deploy steps as autonomous Actions.
          </p>
        </div>
        <div className="flex flex-col gap-1.5 rounded-lg border border-border bg-background p-3">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <Shield className="size-3.5 text-ok" aria-hidden="true" />
            <span>Phase 2B · Eliza Cloud Hosting</span>
          </div>
          <p className="text-xs text-muted-foreground">
            One-click managed Postgres/pgvector provisioning, encrypted secrets vault, and always-on
            hosted Eliza agents billed through the same Stripe credit ledger.
          </p>
        </div>
      </div>
      <div className="flex items-center gap-2 text-xs text-ok">
        <CheckCircle2 className="size-3.5" aria-hidden="true" />
        <span>
          Adapter seams active today: <span className="font-mono">runtimeAdapter</span> &amp;{" "}
          <span className="font-mono">cloudAdapter</span> per workspace.
        </span>
      </div>
    </Card>
  );
}

export function CloudPanel({ snapshot, store }: CloudPanelProps) {
  return (
    <Tabs defaultValue="vibecloud" className="flex h-full flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <TabsList>
          <TabsTrigger value="vibecloud">
            <Server className="size-3.5" aria-hidden="true" />
            <span>VibeCloud</span>
          </TabsTrigger>
          <TabsTrigger value="supabase">
            <Database className="size-3.5" aria-hidden="true" />
            <span>Supabase</span>
          </TabsTrigger>
          <TabsTrigger value="vercel">
            <Rocket className="size-3.5" aria-hidden="true" />
            <span>Vercel</span>
          </TabsTrigger>
          <TabsTrigger value="eliza">
            <Bot className="size-3.5" aria-hidden="true" />
            <span>Eliza Cloud</span>
          </TabsTrigger>
        </TabsList>
        {snapshot.cloud.demoMode && <Badge variant="info">Demo Cloud Sandbox</Badge>}
      </div>

      <TabsContent value="vibecloud" className="overflow-y-auto pr-1">
        <VibeCloudTabSection snapshot={snapshot} store={store} />
      </TabsContent>

      <TabsContent value="supabase" className="overflow-y-auto pr-1">
        <SupabaseTabSection snapshot={snapshot} store={store} />
      </TabsContent>

      <TabsContent value="vercel" className="overflow-y-auto pr-1">
        <VercelTabSection snapshot={snapshot} store={store} />
      </TabsContent>

      <TabsContent value="eliza" className="overflow-y-auto pr-1">
        <ElizaRoadmapTabSection />
      </TabsContent>
    </Tabs>
  );
}
