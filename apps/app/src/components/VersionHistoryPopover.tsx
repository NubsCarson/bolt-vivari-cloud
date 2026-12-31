import { useState } from "react";
import { KEPT_VERSIONS_BY_TIER } from "@repo/contracts";
import { BookmarkPlus, ChevronDown, History, RotateCcw } from "lucide-react";
import { Button, Input, Popover, Separator, Spinner } from "@repo/ui";
import type { PlatformSnapshot, PlatformStore } from "../state/platform-store.ts";
import { isRealFreeTierAccount } from "../state/types.ts";

export interface VersionHistoryPopoverProps {
  readonly snapshot: PlatformSnapshot;
  readonly store: PlatformStore;
}

function formatRelativeTime(epochMs: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - epochMs) / 1000));
  if (diffSec < 60) return "just now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

export function VersionHistoryPopover({ snapshot, store }: VersionHistoryPopoverProps) {
  const [checkpointLabel, setCheckpointLabel] = useState("");
  const [savingCheckpoint, setSavingCheckpoint] = useState(false);
  const { snapshotHistory } = snapshot;
  const latest = snapshotHistory.snapshots[0] ?? null;
  const triggerText = latest ? latest.label : "History";
  const selectedDetail = snapshotHistory.selectedDetail;

  const handleSaveCheckpoint = async () => {
    if (savingCheckpoint) return;
    setSavingCheckpoint(true);
    try {
      await store.createCheckpoint(checkpointLabel.trim() || undefined);
      setCheckpointLabel("");
    } finally {
      setSavingCheckpoint(false);
    }
  };

  return (
    <Popover
      triggerLabel="Version history"
      triggerClassName="h-8 rounded-lg border-border bg-surface-elevated/80 px-2.5 text-xs font-mono text-muted-foreground shadow-control hover:bg-accent hover:text-foreground"
      contentClassName="w-80 p-3"
      trigger={
        <span
          className="inline-flex items-center gap-1.5"
          onClick={() => void store.refreshSnapshots()}
        >
          <History className="size-3.5" aria-hidden="true" />
          <span className="hidden sm:inline">{triggerText}</span>
          <ChevronDown className="hidden size-3 opacity-70 sm:block" aria-hidden="true" />
        </span>
      }
    >
      {(close) => (
        <div className="flex flex-col gap-2.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-foreground">Version history</span>
            <button
              type="button"
              onClick={() => void store.refreshSnapshots()}
              className="text-xs text-muted-foreground transition-colors hover:text-foreground"
            >
              Refresh
            </button>
          </div>

          <form
            className="flex items-center gap-1.5"
            onSubmit={(event) => {
              event.preventDefault();
              void handleSaveCheckpoint();
            }}
          >
            <Input
              id="checkpoint-label-input"
              name="checkpointLabel"
              aria-label="Checkpoint name"
              placeholder="Checkpoint name (optional)..."
              value={checkpointLabel}
              maxLength={120}
              disabled={savingCheckpoint}
              onChange={(event) => setCheckpointLabel(event.target.value)}
              className="h-7 flex-1 text-xs"
            />
            <Button
              type="submit"
              variant="outline"
              size="sm"
              loading={savingCheckpoint}
              className="h-7 shrink-0 gap-1 px-2 text-xs"
            >
              <BookmarkPlus className="size-3" aria-hidden="true" />
              <span>Save checkpoint</span>
            </Button>
          </form>

          {snapshotHistory.loadingList && snapshotHistory.snapshots.length === 0 ? (
            <div className="flex items-center gap-2 py-4 text-xs text-muted-foreground">
              <Spinner size="sm" aria-hidden />
              <span>Loading versions...</span>
            </div>
          ) : snapshotHistory.snapshots.length === 0 ? (
            <p className="py-3 text-xs text-muted-foreground">
              Snapshots appear automatically after each edit.
            </p>
          ) : (
            <ul
              data-obsidian="scroll"
              className="flex max-h-48 flex-col gap-1 overflow-y-auto"
            >
              {snapshotHistory.snapshots.map((item) => {
                const isSelected = selectedDetail?.snapshot.id === item.id;
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      onClick={() => void store.inspectSnapshot(item.id)}
                      className={`flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-left text-xs transition-colors ${
                        isSelected
                          ? "border-foreground/30 bg-accent text-foreground"
                          : "border-transparent hover:bg-accent/60 text-foreground"
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="truncate font-mono font-medium">{item.label}</span>
                        <span className="shrink-0 text-muted-foreground">
                          {item.fileCount} {item.fileCount === 1 ? "file" : "files"}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-2 text-muted-foreground">
                        <span>{formatRelativeTime(item.createdAt)}</span>
                        {item.isLatest && (
                          <span className="size-1.5 rounded-full bg-ok" title="Current version" />
                        )}
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          {isRealFreeTierAccount(snapshot) && (
            <p className="text-xs text-muted-foreground">
              Free keeps {KEPT_VERSIONS_BY_TIER.free} versions: the newest two, then the ones you named.
            </p>
          )}

          {snapshotHistory.loadingDetail && (
            <div className="flex items-center gap-2 border-t border-border pt-2.5 text-xs text-muted-foreground">
              <Spinner size="sm" aria-hidden />
              <span>Loading file diff...</span>
            </div>
          )}

          {selectedDetail && !snapshotHistory.loadingDetail && (
            <>
              <Separator />
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs font-medium text-foreground">
                    {selectedDetail.snapshot.label} changes
                  </span>
                  {!selectedDetail.snapshot.isLatest && (
                    <Button
                      variant="primary"
                      size="sm"
                      loading={snapshotHistory.restoring}
                      onClick={() => {
                        void store.restoreSnapshot(selectedDetail.snapshot.id);
                        close();
                      }}
                      className="h-7 px-2.5 text-xs"
                    >
                      <RotateCcw className="size-3" aria-hidden="true" />
                      <span>Restore</span>
                    </Button>
                  )}
                </div>
                {selectedDetail.diffs.length === 0 ? (
                  <p className="text-xs text-muted-foreground">No file differences from previous version.</p>
                ) : (
                  <ul className="flex max-h-40 flex-col gap-1.5 overflow-y-auto">
                    {selectedDetail.diffs.slice(0, 8).map((diff) => (
                      <li
                        key={diff.path}
                        className="rounded-md border border-border/80 bg-muted/40 px-2 py-1.5 text-xs"
                      >
                        <div className="flex items-center justify-between gap-2 font-mono">
                          <span className="truncate text-foreground">{diff.path}</span>
                          <span className="shrink-0 tabular-nums">
                            <span className="text-ok">+{diff.linesAdded}</span>{" "}
                            <span className="text-destructive">-{diff.linesRemoved}</span>
                          </span>
                        </div>
                        {diff.preview && (
                          <pre className="mt-1 max-h-20 overflow-x-auto font-mono text-xs text-muted-foreground">
                            {diff.preview}
                          </pre>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </Popover>
  );
}
