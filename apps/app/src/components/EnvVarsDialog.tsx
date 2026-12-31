import { useState } from "react";
import { Eye, EyeOff, Plus, Trash2 } from "lucide-react";
import { Alert, Button, Input, NativeDialog } from "@repo/ui";
import type { PlatformSnapshot, PlatformStore } from "../state/platform-store.ts";

export interface EnvVarsDialogProps {
  readonly snapshot: PlatformSnapshot;
  readonly store: PlatformStore;
}

interface EnvEntryRow {
  readonly key: string;
  readonly value: string;
}

function toRows(envVars: Readonly<Record<string, string>>): readonly EnvEntryRow[] {
  return Object.entries(envVars).map(([key, value]) => ({ key, value }));
}

export function EnvVarsDialog({ snapshot, store }: EnvVarsDialogProps) {
  const open = snapshot.openModal === "env";
  const [draftRows, setDraftRows] = useState<readonly EnvEntryRow[] | null>(null);
  const [revealedKeys, setRevealedKeys] = useState<Readonly<Record<string, boolean>>>({});
  const [newKey, setNewKey] = useState("");
  const [newValue, setNewValue] = useState("");
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);

  const rows = draftRows ?? toRows(snapshot.envVars);

  const toggleReveal = (key: string) => {
    setRevealedKeys((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const addEntry = () => {
    const cleanKey = newKey.trim().replace(/\s+/g, "_");
    if (!cleanKey) return;
    const next = [...rows.filter((item) => item.key !== cleanKey), { key: cleanKey, value: newValue }];
    setDraftRows(next);
    setNewKey("");
    setNewValue("");
  };

  const removeEntry = (key: string) => {
    setDraftRows(rows.filter((item) => item.key !== key));
  };

  const updateValue = (key: string, value: string) => {
    setDraftRows(rows.map((item) => (item.key === key ? { ...item, value } : item)));
  };

  const handleSave = async () => {
    setSaving(true);
    const record: Record<string, string> = {};
    for (const row of rows) {
      const cleanKey = row.key.trim();
      if (cleanKey) record[cleanKey] = row.value;
    }
    if (newKey.trim()) {
      record[newKey.trim().replace(/\s+/g, "_")] = newValue;
      setNewKey("");
      setNewValue("");
    }
    const saved = await store.saveEnvVars(record);
    setSaving(false);
    setFailed(!saved);
    setDraftRows(saved ? null : toRows(record));
    if (saved) store.openModal(null);
  };

  return (
    <NativeDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          setFailed(false);
          setDraftRows(null);
          setRevealedKeys({});
        }
        store.openModal(next ? "env" : null);
      }}
      title="Environment variables"
      description="Synced into .env.local inside Vivari Studio and forwarded when publishing to VibeCloud or Vercel."
      className="w-[min(94vw,40rem)]"
    >
      <div className="flex flex-col gap-4">
        <p className="text-xs text-muted-foreground">
          These values stay in this browser. After you reload the page, enter them again.
        </p>
        {failed && snapshot.urgentAlert && <Alert variant="destructive">{snapshot.urgentAlert}</Alert>}
        {rows.length === 0 ? (
          <p className="rounded-lg border border-border bg-muted/30 px-3.5 py-4 text-xs text-muted-foreground">
            No environment variables configured yet. Add a key below (for example{" "}
            <span className="font-mono">VITE_API_URL</span>).
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            {rows.map((row) => {
              const revealed = Boolean(revealedKeys[row.key]);
              return (
                <div
                  key={row.key}
                  className="grid grid-cols-1 items-center gap-2 rounded-lg border border-border bg-card p-2 sm:grid-cols-12"
                >
                  <span className="truncate px-1.5 font-mono text-xs font-medium text-foreground sm:col-span-4">
                    {row.key}
                  </span>
                  <div className="flex items-center gap-1.5 sm:col-span-8">
                    <Input
                      id={`env-var-value-${row.key}`}
                      name={`envVar_${row.key}`}
                      type={revealed ? "text" : "password"}
                      aria-label={`Value for ${row.key}`}
                      value={row.value}
                      onChange={(event) => updateValue(row.key, event.target.value)}
                      className="h-8 font-mono text-xs"
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={revealed ? `Hide ${row.key}` : `Reveal ${row.key}`}
                      onClick={() => toggleReveal(row.key)}
                      className="size-8 shrink-0 text-muted-foreground hover:text-foreground"
                    >
                      {revealed ? (
                        <EyeOff className="size-3.5" aria-hidden="true" />
                      ) : (
                        <Eye className="size-3.5" aria-hidden="true" />
                      )}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={`Remove ${row.key}`}
                      onClick={() => removeEntry(row.key)}
                      className="size-8 shrink-0 text-muted-foreground hover:text-destructive"
                    >
                      <Trash2 className="size-3.5" aria-hidden="true" />
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        <form
          className="grid grid-cols-1 gap-2 sm:grid-cols-12"
          onSubmit={(event) => {
            event.preventDefault();
            addEntry();
          }}
        >
          <div className="sm:col-span-4">
            <Input
              id="env-var-new-key"
              name="newEnvKey"
              aria-label="New environment variable key"
              placeholder="VITE_API_KEY"
              value={newKey}
              onChange={(event) => setNewKey(event.target.value)}
              className="h-8 font-mono text-xs"
            />
          </div>
          <div className="sm:col-span-6">
            <Input
              id="env-var-new-value"
              name="newEnvValue"
              aria-label="New environment variable value"
              placeholder="Value"
              value={newValue}
              onChange={(event) => setNewValue(event.target.value)}
              className="h-8 font-mono text-xs"
            />
          </div>
          <div className="sm:col-span-2">
            <Button
              type="submit"
              variant="outline"
              size="sm"
              disabled={!newKey.trim()}
              className="h-8 w-full text-xs"
            >
              <Plus className="size-3.5" aria-hidden="true" />
              <span>Add</span>
            </Button>
          </div>
        </form>

        <div className="flex items-center justify-end gap-2 border-t border-border pt-3">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setFailed(false);
              setDraftRows(null);
              store.openModal(null);
            }}
          >
            Cancel
          </Button>
          <Button type="button" variant="primary" size="sm" loading={saving} onClick={() => void handleSave()}>
            Save to .env.local
          </Button>
        </div>
      </div>
    </NativeDialog>
  );
}
