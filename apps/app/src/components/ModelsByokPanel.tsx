import { useState } from "react";
import { KeyRound, Lock, LogOut, Sparkles, Trash2 } from "lucide-react";
import type { ByokProvider } from "@repo/contracts";
import { Badge, Button, Card, Input, Separator, Switch } from "@repo/ui";
import type { PlatformSnapshot, PlatformStore } from "../state/platform-store.ts";
import { isFreeOpenRouterAccount, isHybridFreeModeAvailable } from "../state/types.ts";

export interface ModelsByokPanelProps {
  readonly snapshot: PlatformSnapshot;
  readonly store: PlatformStore;
}

const PROVIDER_META: Readonly<
  Record<ByokProvider, { readonly name: string; readonly placeholder: string }>
> = {
  openrouter: {
    name: "OpenRouter",
    placeholder: "sk-or-v1-...",
  },
  anthropic: {
    name: "Anthropic",
    placeholder: "sk-ant-...",
  },
  openai: {
    name: "OpenAI",
    placeholder: "sk-...",
  },
  gemini: {
    name: "Google Gemini",
    placeholder: "AIza...",
  },
};

function ProviderApiKeyRow({
  provider,
  connected,
  accountLabel,
  keyAllowed,
  preferred,
  showPreference,
  busy,
  onSave,
  onDelete,
  onTogglePreferred,
}: {
  readonly provider: ByokProvider;
  readonly connected: boolean;
  readonly accountLabel: string | null;
  readonly keyAllowed: boolean;
  readonly preferred: boolean;
  readonly showPreference: boolean;
  readonly busy: boolean;
  readonly onSave: (apiKey: string) => void;
  readonly onDelete: () => void;
  readonly onTogglePreferred: (checked: boolean) => void;
}) {
  const [draftKey, setDraftKey] = useState("");
  const meta = PROVIDER_META[provider];

  return (
    <Card className="gap-2.5 bg-surface-chrome/80 p-3.5 shadow-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-sm font-semibold text-foreground">{meta.name}</span>
          <Badge variant={connected ? "ok" : "outline"}>
            {connected ? accountLabel ?? "Connected" : "Not set"}
          </Badge>
        </div>

        {connected && (
          <div className="flex items-center gap-3">
            {showPreference && (
              <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                <Switch
                  aria-label={`Prefer ${meta.name} API key for chat`}
                  checked={preferred}
                  onCheckedChange={onTogglePreferred}
                />
                <span>Prefer</span>
              </label>
            )}
            <Button
              variant="ghost"
              size="icon"
              aria-label={`Remove ${meta.name} API key`}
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
          if (!trimmed || !keyAllowed) return;
          setDraftKey("");
          onSave(trimmed);
        }}
      >
        <Input
          id={`byok-api-key-${provider}`}
          name={`byokApiKey_${provider}`}
          type="password"
          aria-label={`${meta.name} API key`}
          placeholder={meta.placeholder}
          value={draftKey}
          disabled={!keyAllowed || busy}
          onChange={(event) => setDraftKey(event.target.value)}
        />
        <Button
          type="submit"
          variant={connected ? "outline" : "primary"}
          size="sm"
          disabled={!keyAllowed || draftKey.trim().length === 0 || busy}
          loading={busy}
        >
          <KeyRound className="size-3.5" aria-hidden="true" />
          <span>{connected ? "Replace" : "Save"}</span>
        </Button>
      </form>
    </Card>
  );
}

export function ModelsByokPanel({ snapshot, store }: ModelsByokPanelProps) {
  const { byok, puter } = snapshot;
  const freeByok = isFreeOpenRouterAccount(snapshot);
  const hybridFree = isHybridFreeModeAvailable(snapshot);
  const keyProviders = freeByok
    ? byok.providers.filter((entry) => entry.provider === "openrouter")
    : byok.providers;

  return (
    <div className="flex flex-col gap-4">
      {hybridFree && (
        <>
          <Card className="gap-3 bg-surface-elevated p-4 shadow-elevated">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex min-w-0 flex-col gap-1">
                <div className="flex items-center gap-2">
                  <Sparkles className="size-4 text-foreground" aria-hidden="true" />
                  <h2 className="text-sm font-semibold text-foreground">Free unlimited builds</h2>
                </div>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Connect a free Puter account to build without limits or an API key.
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {puter.signedIn ? (
                  <>
                    <Badge variant="ok">@{puter.username ?? "puter"} · Connected</Badge>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={puter.busy}
                      onClick={() => void store.disconnectPuter()}
                      className="h-8 gap-1 px-2.5 text-xs text-muted-foreground hover:text-foreground"
                    >
                      <LogOut className="size-3.5" aria-hidden="true" />
                      <span>Disconnect</span>
                    </Button>
                  </>
                ) : (
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    onClick={() => store.openPuterAuthBridge()}
                    className="h-8 gap-1.5 px-3 text-xs"
                  >
                    <Sparkles className="size-3.5" aria-hidden="true" />
                    <span>Connect Puter</span>
                  </Button>
                )}
              </div>
            </div>
          </Card>
          <Separator />
        </>
      )}

      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Lock className="size-4 text-muted-foreground" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-foreground">
              Use your own API key (Optional)
            </h2>
          </div>
          {!byok.byokAllowed && <Badge variant="outline">Scale plan</Badge>}
        </div>

        <p className="text-xs leading-relaxed text-muted-foreground">
          {freeByok
            ? "Already have an OpenRouter key? Paste it below to use free models with your own account. Your key stays encrypted."
            : "Paste a provider key below to use your own account. Keys stay encrypted and never return to the browser."}
        </p>

        <div className="grid gap-3">
          {keyProviders.map((entry) => (
            <ProviderApiKeyRow
              key={entry.provider}
              provider={entry.provider}
              connected={entry.connected}
              accountLabel={entry.accountLabel}
              keyAllowed={byok.byokAllowed}
              preferred={byok.preferredProvider === entry.provider}
              showPreference={!freeByok}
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
