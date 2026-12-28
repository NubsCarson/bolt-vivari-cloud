import { useState } from "react";
import {
  Check,
  CheckCircle2,
  Copy,
  CreditCard,
  Flame,
  Megaphone,
  Send,
  Share2,
  ShieldCheck,
  Sparkles,
  TrendingUp,
} from "lucide-react";
import type {
  BreakoutStatus,
  GtmArtifact,
  GtmArtifactStatus,
  StripePaywallBillingMode,
  ViralOgAccent,
} from "@repo/contracts";
import {
  Alert,
  Badge,
  Button,
  Card,
  Input,
  Label,
  Progress,
  Select,
  Separator,
  Switch,
} from "@repo/ui";
import type { PlatformSnapshot, PlatformStore } from "../state/platform-store.ts";

export interface LaunchGtmPanelProps {
  readonly snapshot: PlatformSnapshot;
  readonly store: PlatformStore;
}

function copyTextSafe(text: string): void {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    void navigator.clipboard.writeText(text).catch(() => undefined);
  }
}

function formatArtifactPreview(content: Readonly<Record<string, unknown>>): string {
  const fields = ["headline", "subject", "body", "positioning", "pitchAngle", "summary", "cta"];
  const parts: string[] = [];
  for (const field of fields) {
    const val = content[field];
    if (typeof val === "string" && val.trim().length > 0) {
      parts.push(val.trim());
    }
  }
  if (parts.length > 0) {
    return parts.slice(0, 3).join(" · ");
  }
  return Object.entries(content)
    .filter(([, value]) => typeof value === "string" || typeof value === "number")
    .slice(0, 3)
    .map(([key, value]) => `${key}: ${String(value)}`)
    .join(" · ");
}

function formatArtifactText(content: Readonly<Record<string, unknown>>): string {
  return ["headline", "subject", "positioning", "fitReason", "body", "pitchAngle", "cta"]
    .map((field) => content[field])
    .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
    .join("\n\n");
}

function currentWeekStart(): string {
  const day = new Date();
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
}

function artifactStatusVariant(status: GtmArtifactStatus): "warn" | "ok" | "info" | "outline" {
  if (status === "draft") return "warn";
  if (status === "approved") return "ok";
  if (status === "emulated_sent") return "info";
  return "outline";
}

function artifactKindLabel(kind: GtmArtifact["kind"]): string {
  if (kind === "icp_playbook") return "ICP Playbook";
  if (kind === "social_post") return "Social Launch";
  if (kind === "cold_outreach") return "Cold Outreach";
  if (kind === "accelerator_app") return "Accelerator App";
  if (kind === "investor_dossier") return "Investor Dossier";
  return "Pitch Script";
}

function breakoutBadgeVariant(status: BreakoutStatus): "ok" | "info" | "secondary" {
  if (status === "breakout") return "ok";
  if (status === "traction") return "info";
  return "secondary";
}

function ViralOgKitCard({ snapshot, store }: LaunchGtmPanelProps) {
  const { activeWorkspace, growth, route } = snapshot;
  const workspaceId =
    activeWorkspace?.id ?? (route.kind === "studio" ? route.workspaceId : null);
  const config = growth.overview?.config;
  const metrics = growth.overview?.metrics;

  const [draftTitle, setDraftTitle] = useState<string | null>(null);
  const [draftTagline, setDraftTagline] = useState<string | null>(null);
  const [draftAccent, setDraftAccent] = useState<ViralOgAccent | null>(null);
  const [draftAttribution, setDraftAttribution] = useState<boolean | null>(null);
  const [copiedRef, setCopiedRef] = useState(false);

  const ogTitle = draftTitle ?? config?.ogTitle ?? activeWorkspace?.title ?? "My vibecel App";
  const ogTagline =
    draftTagline ?? config?.ogTagline ?? "Shipped live with built-in referral growth & Stripe";
  const ogAccent: ViralOgAccent = draftAccent ?? config?.ogAccent ?? "cobalt";
  const attributionEnabled = draftAttribution ?? config?.attributionEnabled ?? true;

  const baseOgUrl =
    metrics?.ogImageUrl ??
    (workspaceId ? `/api/growth/og/${encodeURIComponent(workspaceId)}.svg` : null);
  const ogPreviewSrc = baseOgUrl
    ? `${baseOgUrl}${baseOgUrl.includes("?") ? "&" : "?"}v=${growth.ogRefreshNonce}`
    : null;
  const referralPath =
    metrics?.referralUrl ??
    (workspaceId ? `/api/growth/ref/${encodeURIComponent(workspaceId)}` : null);
  const referralUrl = referralPath ? new URL(referralPath, window.location.origin).toString() : "";

  return (
    <Card className="gap-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Share2 className="size-4 text-primary" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-foreground">
            Viral OG Social Card &amp; Network Attribution
          </h2>
        </div>
        <Badge variant="info" className="tabular-nums">
          {growth.overview?.referralClickCount ?? metrics?.totalReferralClicks ?? 0} referral clicks
        </Badge>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="flex flex-col gap-2">
          {ogPreviewSrc ? (
            <img
              src={ogPreviewSrc}
              alt={`Dynamic Open Graph social card for ${ogTitle}`}
              className="aspect-video w-full rounded-lg border border-border bg-muted object-cover"
            />
          ) : (
            <div
              aria-hidden="true"
              className="aspect-video w-full rounded-lg border border-border bg-muted"
            />
          )}
          <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs">
            <span className="truncate font-mono text-muted-foreground">{referralUrl}</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                copyTextSafe(referralUrl);
                setCopiedRef(true);
              }}
            >
              {copiedRef ? (
                <Check className="size-3.5 text-ok" aria-hidden="true" />
              ) : (
                <Copy className="size-3.5" aria-hidden="true" />
              )}
              <span>{copiedRef ? "Copied" : "Copy Link"}</span>
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            The link counts clicks. It opens your app once you deploy it to Vercel with Publish, and
            the vibecel home page until then. X and Facebook do not show this kind of picture (SVG).
          </p>
        </div>

        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <Label htmlFor="og-title-input">OG Headline</Label>
            <Input
              id="og-title-input"
              value={ogTitle}
              onChange={(event) => setDraftTitle(event.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="og-tagline-input">OG Tagline</Label>
            <Input
              id="og-tagline-input"
              value={ogTagline}
              onChange={(event) => setDraftTagline(event.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="og-accent-select">Card Accent Theme</Label>
            <Select
              id="og-accent-select"
              value={ogAccent}
              onChange={(event) => setDraftAccent(event.target.value as ViralOgAccent)}
            >
              <option value="cobalt">Cobalt</option>
              <option value="emerald">Emerald</option>
              <option value="amber">Amber</option>
              <option value="violet">Violet</option>
              <option value="slate">Slate</option>
            </Select>
          </div>

          <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-background px-3 py-2">
            <Label htmlFor="viral-attribution-switch" className="text-xs font-medium">
              Built with vibecel · Join the Network badge
            </Label>
            <Switch
              id="viral-attribution-switch"
              checked={attributionEnabled}
              onCheckedChange={(checked) => setDraftAttribution(checked)}
            />
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            <Button
              type="button"
              variant="outline"
              size="sm"
              loading={growth.busy}
              onClick={() =>
                void store.updateGrowthConfig({
                  ogTitle,
                  ogTagline,
                  ogAccent,
                  attributionEnabled,
                })
              }
            >
              Save Settings
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              loading={growth.busy}
              onClick={() =>
                void store.injectViralGrowth({
                  ogTitle,
                  ogTagline,
                  ogAccent,
                  attributionEnabled,
                })
              }
            >
              <Sparkles className="size-3.5" aria-hidden="true" />
              <span>Inject OG &amp; Badge into App</span>
            </Button>
          </div>
        </div>
      </div>

      {growth.lastViralResult && (
        <Alert variant="info">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span>
              Injected {growth.lastViralResult.fileOps.length} viral growth file updates (
              {growth.lastViralResult.framework}) into vibecel Studio:{" "}
              <span className="font-mono">
                {Object.keys(growth.lastViralResult.updatedFiles).join(", ")}
              </span>
            </span>
          </div>
        </Alert>
      )}
    </Card>
  );
}

function StripePaywallKitCard({ snapshot, store }: LaunchGtmPanelProps) {
  const { activeWorkspace, growth } = snapshot;
  const config = growth.overview?.config;

  const [productName, setProductName] = useState(
    `${activeWorkspace?.title ?? "Workspace"} Pro`,
  );
  const [priceUsd, setPriceUsd] = useState(String(config?.stripePriceUsd ?? 29));
  const [billingMode, setBillingMode] = useState<StripePaywallBillingMode>(
    config?.stripeBillingMode ?? "subscription",
  );

  const parsedPrice = Math.max(1, Number.parseInt(priceUsd, 10) || 29);

  return (
    <Card className="gap-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <CreditCard className="size-4 text-primary" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-foreground">
            1-Click Stripe Paywall Kit
          </h2>
        </div>
        <Badge variant="outline">Server-safe · No secret keys in client</Badge>
      </div>

      <form
        className="grid grid-cols-1 gap-3 sm:grid-cols-3"
        onSubmit={(event) => {
          event.preventDefault();
          void store.injectStripePaywall({
            productName: productName.trim() || "Pro Plan",
            priceUsd: parsedPrice,
            billingMode,
          });
        }}
      >
        <div className="flex flex-col gap-1">
          <Label htmlFor="stripe-product-name">Offer Name</Label>
          <Input
            id="stripe-product-name"
            value={productName}
            onChange={(event) => setProductName(event.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="stripe-price-usd">Price (USD)</Label>
          <Input
            id="stripe-price-usd"
            type="number"
            min={1}
            max={9999}
            value={priceUsd}
            onChange={(event) => setPriceUsd(event.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="stripe-billing-mode">Billing Model</Label>
          <Select
            id="stripe-billing-mode"
            value={billingMode}
            onChange={(event) => setBillingMode(event.target.value as StripePaywallBillingMode)}
          >
            <option value="subscription">Monthly Subscription</option>
            <option value="one_time">One-Time Purchase</option>
          </Select>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 sm:col-span-3">
          <p className="text-xs text-muted-foreground">
            Adds a price card to your files. To take real money, create a Stripe payment link and
            save it under Env as <span className="font-mono">VITE_STRIPE_CHECKOUT_URL</span> (Next.js:{" "}
            <span className="font-mono">NEXT_PUBLIC_STRIPE_CHECKOUT_URL</span>). Without it the button
            only pretends to sell.
          </p>
          <Button type="submit" variant="primary" size="sm" loading={growth.busy}>
            <CreditCard className="size-3.5" aria-hidden="true" />
            <span>Inject Stripe Paywall into App</span>
          </Button>
        </div>
      </form>

      {growth.lastStripeResult && (
        <Alert variant="info">
          <div className="flex flex-col gap-1 text-xs">
            <span className="font-semibold">{growth.lastStripeResult.summary}</span>
            <span className="font-mono text-muted-foreground">
              Updated: {Object.keys(growth.lastStripeResult.updatedFiles).join(", ")}
            </span>
            <span>
              The card is not on a page yet. Ask in the chat: &ldquo;Show StripePaywallCard on the
              first page&rdquo;.
            </span>
          </div>
        </Alert>
      )}
    </Card>
  );
}

function GtmPlaybookQueueCard({ snapshot, store }: LaunchGtmPanelProps) {
  const { activeWorkspace, growth } = snapshot;
  const artifacts = growth.overview?.artifacts ?? [];
  const playbook = growth.lastPlaybook;
  const [copiedArtifactId, setCopiedArtifactId] = useState<string | null>(null);

  return (
    <Card className="gap-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Megaphone className="size-4 text-primary" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-foreground">
            ICP &amp; Distribution Playbook · Human Approval Queue
          </h2>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="ok">
            <ShieldCheck className="size-3" aria-hidden="true" />
            <span>Nothing is sent</span>
          </Badge>
          <Button
            type="button"
            variant="primary"
            size="sm"
            loading={growth.busy}
            onClick={() =>
              void store.generateGtmPlaybook({
                productName: activeWorkspace?.title,
              })
            }
          >
            <Sparkles className="size-3.5" aria-hidden="true" />
            <span>Generate GTM Playbook</span>
          </Button>
        </div>
      </div>

      {playbook && (
        <div className="flex flex-col gap-3 rounded-lg border border-border bg-muted/30 p-3 text-xs">
          <div className="flex flex-col gap-1">
            <span className="font-semibold text-foreground">{playbook.productName} Positioning</span>
            <p className="text-muted-foreground">{playbook.positioning}</p>
          </div>
          {playbook.icpPersonas.length > 0 && (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {playbook.icpPersonas.map((persona) => (
                <div
                  key={persona.id}
                  className="flex flex-col gap-1 rounded-md border border-border bg-card p-2.5"
                >
                  <span className="font-semibold text-foreground">
                    {persona.name} · {persona.role}
                  </span>
                  <span className="text-muted-foreground">{persona.painPoint}</span>
                  <span className="font-mono text-xs text-primary">
                    {persona.channels.join(" · ")}
                  </span>
                </div>
              ))}
            </div>
          )}
          {playbook.singlePlayerHooks.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {playbook.singlePlayerHooks.map((hook) => (
                <Badge key={hook.id} variant="secondary">
                  {hook.title} ({hook.timeToValue})
                </Badge>
              ))}
            </div>
          )}
        </div>
      )}

      {artifacts.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          Fills ready-made texts with your app&apos;s name: launch posts for X, Hacker News and
          Reddit, outreach emails and accelerator answers. Copy one, edit it and send it yourself.
        </p>
      ) : (
        <ul className="flex flex-col gap-2.5">
          {artifacts.map((artifact) => (
            <li
              key={artifact.id}
              className="flex flex-col gap-2 rounded-lg border border-border bg-background p-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="outline">{artifactKindLabel(artifact.kind)}</Badge>
                  <span className="text-xs font-semibold text-foreground">{artifact.title}</span>
                </div>
                <Badge variant={artifactStatusVariant(artifact.status)}>{artifact.status}</Badge>
              </div>
              <p className="line-clamp-2 text-xs text-muted-foreground">
                {formatArtifactPreview(artifact.content)}
              </p>
              <div className="flex flex-wrap items-center justify-end gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-label={`Copy ${artifact.title}`}
                  onClick={() => {
                    copyTextSafe(formatArtifactText(artifact.content));
                    setCopiedArtifactId(artifact.id);
                  }}
                >
                  {copiedArtifactId === artifact.id ? (
                    <Check className="size-3.5 text-ok" aria-hidden="true" />
                  ) : (
                    <Copy className="size-3.5" aria-hidden="true" />
                  )}
                  <span>{copiedArtifactId === artifact.id ? "Copied" : "Copy"}</span>
                </Button>
                {artifact.status === "draft" && (
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    disabled={growth.busy}
                    onClick={() => void store.updateGtmArtifactStatus(artifact.id, "approved")}
                  >
                    <CheckCircle2 className="size-3.5" aria-hidden="true" />
                    <span>Approve Draft</span>
                  </Button>
                )}
                {artifact.status === "approved" && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={growth.busy}
                    onClick={() =>
                      void store.updateGtmArtifactStatus(artifact.id, "emulated_sent")
                    }
                  >
                    <Send className="size-3.5" aria-hidden="true" />
                    <span>Simulate Send (Emulator)</span>
                  </Button>
                )}
                {artifact.status !== "archived" && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={growth.busy}
                    onClick={() => void store.updateGtmArtifactStatus(artifact.id, "archived")}
                  >
                    Archive
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function WeeklyTractionCard({ snapshot, store }: LaunchGtmPanelProps) {
  const { growth } = snapshot;
  const metrics = growth.overview?.metrics;
  const weeks = metrics?.weeks ?? [];

  const [weekStartIso, setWeekStartIso] = useState(currentWeekStart);
  const [activeUsers, setActiveUsers] = useState("");
  const [newSignups, setNewSignups] = useState("");
  const [referralClicks, setReferralClicks] = useState("");
  const [mrrDollars, setMrrDollars] = useState("");
  const [notes, setNotes] = useState("");

  return (
    <Card className="gap-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <TrendingUp className="size-4 text-primary" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-foreground">
            Weekly Traction &amp; 6-Week Doubling Tracker
          </h2>
        </div>
        {metrics && (
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant={breakoutBadgeVariant(metrics.breakoutStatus)}>
              {metrics.breakoutStatus === "breakout" && (
                <Flame className="size-3" aria-hidden="true" />
              )}
              <span>{metrics.breakoutStatus}</span>
            </Badge>
            {metrics.wowMultiplier != null && (
              <Badge variant="outline" className="tabular-nums">
                {metrics.wowMultiplier.toFixed(2)}x WoW
              </Badge>
            )}
            {metrics.raiseReady && <Badge variant="ok">Raise-Ready</Badge>}
          </div>
        )}
      </div>

      {metrics && (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between text-xs">
            <span className="text-muted-foreground">Consecutive 2x+ WoW Doubling Weeks</span>
            <span className="font-semibold text-foreground tabular-nums">
              {metrics.doublingStreakWeeks} / {metrics.doublingTargetWeeks} weeks
            </span>
          </div>
          <Progress
            value={metrics.doublingStreakWeeks}
            max={metrics.doublingTargetWeeks}
            aria-label="Workspace 6-week doubling tracker"
          />
        </div>
      )}

      {weeks.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full text-left text-xs">
            <caption className="sr-only">
              Weekly active users, signups, referral clicks, and monthly recurring revenue
            </caption>
            <thead className="border-b border-border bg-muted/50 text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">
                  Week
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  WAU
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  Signups
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  Referrals
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  MRR
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  Notes
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border bg-background">
              {weeks.map((week) => (
                <tr key={week.id}>
                  <td className="px-3 py-2 font-mono">{week.weekStartIso}</td>
                  <td className="px-3 py-2 font-semibold tabular-nums">
                    {week.activeUsers.toLocaleString()}
                  </td>
                  <td className="px-3 py-2 tabular-nums">{week.newSignups.toLocaleString()}</td>
                  <td className="px-3 py-2 tabular-nums">
                    {week.referralClicks.toLocaleString()}
                  </td>
                  <td className="px-3 py-2 font-semibold tabular-nums">
                    ${Math.round(week.mrrCents / 100).toLocaleString()}
                  </td>
                  <td className="px-3 py-2 text-muted-foreground">{week.notes}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Separator />

      <form
        className="grid grid-cols-2 gap-2.5 sm:grid-cols-3"
        onSubmit={(event) => {
          event.preventDefault();
          void store.upsertTractionWeek({
            weekStartIso: weekStartIso.trim() || currentWeekStart(),
            activeUsers: Math.max(0, Number.parseInt(activeUsers, 10) || 0),
            newSignups: Math.max(0, Number.parseInt(newSignups, 10) || 0),
            referralClicks: Math.max(0, Number.parseInt(referralClicks, 10) || 0),
            mrrCents: Math.max(0, Number.parseInt(mrrDollars, 10) || 0) * 100,
            notes: notes.trim(),
          });
        }}
      >
        <div className="flex flex-col gap-1">
          <Label htmlFor="traction-week-iso">Week Start</Label>
          <Input
            id="traction-week-iso"
            value={weekStartIso}
            onChange={(event) => setWeekStartIso(event.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="traction-wau">Active Users</Label>
          <Input
            id="traction-wau"
            type="number"
            min={0}
            value={activeUsers}
            onChange={(event) => setActiveUsers(event.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="traction-signups">Signups</Label>
          <Input
            id="traction-signups"
            type="number"
            min={0}
            value={newSignups}
            onChange={(event) => setNewSignups(event.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="traction-referrals">Referrals</Label>
          <Input
            id="traction-referrals"
            type="number"
            min={0}
            value={referralClicks}
            onChange={(event) => setReferralClicks(event.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="traction-mrr">MRR ($)</Label>
          <Input
            id="traction-mrr"
            type="number"
            min={0}
            value={mrrDollars}
            onChange={(event) => setMrrDollars(event.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="traction-notes">Milestone Note</Label>
          <Input
            id="traction-notes"
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
          />
        </div>
        <div className="col-span-2 flex flex-wrap items-center justify-between gap-2 sm:col-span-3">
          <p className="text-xs text-muted-foreground">
            Type in your own numbers. vibecel does not measure them for you.
          </p>
          <Button
            type="submit"
            variant="secondary"
            size="sm"
            loading={growth.busy}
            disabled={activeUsers.trim().length === 0}
          >
            Log Traction Week
          </Button>
        </div>
      </form>
    </Card>
  );
}

export function LaunchGtmPanel({ snapshot, store }: LaunchGtmPanelProps) {
  return (
    <div className="flex flex-col gap-4">
      <ViralOgKitCard snapshot={snapshot} store={store} />
      <StripePaywallKitCard snapshot={snapshot} store={store} />
      <GtmPlaybookQueueCard snapshot={snapshot} store={store} />
      <WeeklyTractionCard snapshot={snapshot} store={store} />
    </div>
  );
}
