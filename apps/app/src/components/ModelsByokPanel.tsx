import { useState } from "react";
import { CheckCircle2, KeyRound, Lock, RefreshCw, Server, Trash2 } from "lucide-react";
import type { ByokProvider } from "@repo/contracts";
import { Alert, Badge, Button, Card, Input, Separator, Switch } from "@repo/ui";
import type { PlatformSnapshot, PlatformStore } from "../state/platform-store.ts";

export interface ModelsByokPanelProps {
  readonly snapshot: PlatformSnapshot;
  readonly store: PlatformStore;
}

const PROVIDER_META: Readonly<
  Record<ByokProvider, { readonly name: string; readonly placeholder: string; readonly models: string }>
> = {
  openrouter: {
    name: "OpenRouter",
    placeholder: "sk-or-v1-... (unified Claude, GPT, Gemini, DeepSeek)",
    models: "Claude Sonnet · GPT-4.1 · Gemini 2.5 · DeepSeek",
  },
  anthropic: {
    name: "Anthropic",
    placeholder: "sk-ant-... (direct Claude Sonnet & Haiku)",
    models: "Claude Sonnet 4 · Claude Haiku",
  },
  openai: {
    name: "OpenAI",
    placeholder: "sk-... (direct GPT-4.1 & o3 reasoning)",
    models: "GPT-4.1 · GPT-4.1-mini · o3",
  },
  gemini: {
    name: "Google Gemini",
    placeholder: "AIza... (direct Gemini 2.5 Pro & Flash)",
    models: "Gemini 2.5 Pro · Gemini 2.5 Flash",
  },
};

function ProviderByokRow({
  provider,
  connected,
  accountLabel,
  byokAllowed,
  preferred,
  busy,
  onSave,
  onDelete,
  onTogglePreferred,
}: {
  readonly provider: ByokProvider;
  readonly connected: boolean;
  readonly accountLabel: string | null;
  readonly byokAllowed: boolean;
  readonly preferred: boolean;
  readonly busy: boolean;
  readonly onSave: (apiKey: string) => void;
  readonly onDelete: () => void;
  readonly onTogglePreferred: (checked: boolean) => void;
}) {
  const [draftKey, setDraftKey] = useState("");
  const meta = PROVIDER_META[provider];

  return (
    <Card className="gap-2.5 p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold text-foreground">{meta.name}</span>
            <Badge variant={connected ? "ok" : "outline"}>
              {connected ? accountLabel ?? "Connected" : "Not set"}
            </Badge>
          </div>
          <span className="text-xs text-muted-foreground">{meta.models}</span>
        </div>

        {connected && (
          <div className="flex items-center gap-3">
            <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
              <Switch
                aria-label={`Prefer ${meta.name} BYOK key for chat`}
                checked={preferred}
                onCheckedChange={onTogglePreferred}
              />
              <span>Prefer</span>
            </label>
            <Button
              variant="ghost"
              size="icon"
              aria-label={`Disconnect ${meta.name} BYOK key`}
              disabled={busy}
              onClick={onDelete}
            >
              <Trash2 className="size-3.5 text-destructive" aria-hidden="true" />
            </Button>
          </div>
        )}
      </div>

      <form
        className="flex flex-col gap-2 sm:flex-row"
        onSubmit={(event) => {
          event.preventDefault();
          const trimmed = draftKey.trim();
          if (!trimmed || !byokAllowed) return;
          setDraftKey("");
          onSave(trimmed);
        }}
      >
        <Input
          type="password"
          aria-label={`${meta.name} API key`}
          placeholder={meta.placeholder}
          value={draftKey}
          disabled={!byokAllowed || busy}
          onChange={(event) => setDraftKey(event.target.value)}
        />
        <Button
          type="submit"
          variant={connected ? "outline" : "primary"}
          size="sm"
          disabled={!byokAllowed || draftKey.trim().length === 0 || busy}
          loading={busy}
        >
          <KeyRound className="size-3.5" aria-hidden="true" />
          <span>{connected ? "Replace" : "Save Key"}</span>
        </Button>
      </form>
    </Card>
  );
}

export function ModelsByokPanel({ snapshot, store }: ModelsByokPanelProps) {
  const { health, byok } = snapshot;
  const providers = health?.providers;

  const gatewayBadges: ReadonlyArray<{ readonly label: string; readonly live: boolean }> = [
    { label: "OpenRouter", live: Boolean(providers?.openrouter) },
    { label: "Anthropic", live: Boolean(providers?.anthropic) },
    { label: "OpenAI", live: Boolean(providers?.openai) },
    { label: "Google Gemini", live: Boolean(providers?.gemini) },
    { label: "Google SSO", live: Boolean(providers?.googleOAuth) },
    { label: providers?.stripeLive ? "Stripe Live" : "Stripe Sandbox", live: Boolean(providers?.stripeLive) },
  ];

  return (
    <div className="flex flex-col gap-4">
      <Card className="gap-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Server className="size-4 text-primary" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-foreground">Hosted Platform AI Gateway</h2>
          </div>
          <div className="flex items-center gap-2">
            <Badge variant={health?.demoMode ? "info" : "ok"}>
              {health?.demoMode ? "Zero-Key Sandbox Mode" : "Cloud Frontier Live"}
            </Badge>
            <Button
              variant="ghost"
              size="icon"
              aria-label="Refresh provider readiness"
              onClick={() => void store.refreshByok()}
            >
              <RefreshCw className="size-3.5" aria-hidden="true" />
            </Button>
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          Live server-side readiness from <span className="font-mono">GET /api/health</span>. Keys
          never leave the server; fast models power context analysis while frontier models power code
          generation and preview auto-repair.
        </p>
        <div className="flex flex-wrap gap-2">
          {gatewayBadges.map((item) => (
            <Badge key={item.label} variant={item.live ? "ok" : "secondary"}>
              <CheckCircle2 className="size-3" aria-hidden="true" />
              <span>
                {item.label}: {item.live ? "Live" : "Sandbox"}
              </span>
            </Badge>
          ))}
        </div>
      </Card>

      <Separator />

      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Lock className="size-4 text-primary" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-foreground">
              Bring Your Own Key (Encrypted BYOK)
            </h2>
          </div>
          <Badge variant={byok.byokAllowed ? "ok" : "warn"}>
            {byok.byokAllowed ? "BYOK Enabled" : "Requires Scale Tier"}
          </Badge>
        </div>

        <Alert variant="info">
          Provider keys are encrypted at rest with server-side AES-256-GCM + HKDF and are never
          returned to the browser. Only masked labels are displayed here.
        </Alert>

        <div className="grid gap-3">
          {byok.providers.map((entry) => (
            <ProviderByokRow
              key={entry.provider}
              provider={entry.provider}
              connected={entry.connected}
              accountLabel={entry.accountLabel}
              byokAllowed={byok.byokAllowed}
              preferred={byok.preferredProvider === entry.provider}
              busy={byok.busy}
              onSave={(apiKey) => void store.saveByokKey(entry.provider, apiKey)}
              onDelete={() => void store.deleteByokKey(entry.provider)}
              onTogglePreferred={(checked) =>
                store.setPreferredByokProvider(checked ? entry.provider : null)
              }
            />
          ))}
        </div>
      </section>
    </div>
  );
}
