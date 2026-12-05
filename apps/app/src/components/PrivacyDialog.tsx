import { useState } from "react";
import { RefreshCw, ShieldAlert, Trash2 } from "lucide-react";
import { Alert, Badge, Button, Card, Label, NativeDialog, Separator, Textarea } from "@repo/ui";
import type { PlatformSnapshot, PlatformStore } from "../state/platform-store.ts";

export interface PrivacyDialogProps {
  readonly snapshot: PlatformSnapshot;
  readonly store: PlatformStore;
}

export function PrivacyDialog({ snapshot, store }: PrivacyDialogProps) {
  const open = snapshot.openModal === "privacy";
  const record = snapshot.context.profile;
  const profile = record?.profile ?? null;
  const [summaryDraft, setSummaryDraft] = useState<string | null>(null);
  const currentSummary = summaryDraft ?? profile?.summary ?? "";

  return (
    <NativeDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setSummaryDraft(null);
        store.openModal(next ? "privacy" : null);
      }}
      title="Personal Context & Privacy"
      description="Inspect, edit, or permanently erase the structured profile inferred from your read-only Gmail & Calendar sync."
      className="w-[min(94vw,46rem)]"
    >
      <div className="flex flex-col gap-4">
        <Alert variant="info">
          Zero raw email bodies or attachments are ever persisted to disk. Only the minimal JSON
          summary shown below is stored, and revoking removes both OAuth tokens and derived signals.
        </Alert>

        {!profile || !record ? (
          <Card className="p-4">
            <p className="text-sm text-muted-foreground">
              No personal context profile is currently stored for your account.
            </p>
            <div className="flex gap-2">
              {snapshot.auth.isDemo ? (
                <Button size="sm" onClick={() => void store.syncContext()}>
                  Sync Demo Context
                </Button>
              ) : (
                <Button
                  size="sm"
                  data-auth-url="/api/auth/google/start?mode=connect_context"
                  onClick={() => void store.startGoogleAuth("connect_context")}
                >
                  Connect Gmail &amp; Calendar
                </Button>
              )}
            </div>
          </Card>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="default">{profile.role}</Badge>
                <Badge variant="secondary">{profile.industry}</Badge>
                <Badge variant="outline">
                  {record.sourceStats.emailsAnalyzed} emails · {record.sourceStats.calendarEventsAnalyzed}{" "}
                  events ({record.sourceStats.lastWindowDays}d)
                </Badge>
              </div>
              <Button
                variant="outline"
                size="sm"
                loading={snapshot.busyContext}
                onClick={() => void store.syncContext()}
              >
                <RefreshCw className="size-3.5" aria-hidden="true" />
                <span>Re-sync</span>
              </Button>
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="context-summary-input">Profile Summary (editable)</Label>
              <Textarea
                id="context-summary-input"
                value={currentSummary}
                rows={3}
                onChange={(event) => setSummaryDraft(event.target.value)}
              />
              {summaryDraft !== null && summaryDraft !== profile.summary && (
                <div className="flex justify-end gap-2">
                  <Button variant="ghost" size="sm" onClick={() => setSummaryDraft(null)}>
                    Reset
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => {
                      const next = summaryDraft;
                      setSummaryDraft(null);
                      void store.updateProfileSummary(next);
                    }}
                  >
                    Save Summary
                  </Button>
                </div>
              )}
            </div>

            <div className="flex flex-col gap-2">
              <h2 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                Recurring Workflows ({profile.recurringWorkflows.length})
              </h2>
              <ul className="flex flex-col gap-2">
                {profile.recurringWorkflows.map((wf) => (
                  <li
                    key={wf.id}
                    className="flex items-start justify-between gap-3 rounded-lg border border-border bg-card p-3"
                  >
                    <div className="flex flex-col gap-0.5">
                      <span className="text-sm font-medium text-foreground">{wf.label}</span>
                      <span className="text-xs text-muted-foreground">
                        {wf.cadence} · {wf.painPoint}
                      </span>
                    </div>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`Remove workflow ${wf.label}`}
                      onClick={() => void store.removeRecurringWorkflow(wf.id)}
                    >
                      <Trash2 className="size-3.5 text-muted-foreground" aria-hidden="true" />
                    </Button>
                  </li>
                ))}
              </ul>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <h2 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                  Detected Tools
                </h2>
                <div className="flex flex-wrap gap-1.5">
                  {profile.toolsUsed.map((tool) => (
                    <Badge key={tool} variant="secondary">
                      {tool}
                    </Badge>
                  ))}
                </div>
              </div>
              <div className="flex flex-col gap-1.5">
                <h2 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                  Upcoming Milestones
                </h2>
                <ul className="flex flex-col gap-1 text-xs text-muted-foreground">
                  {profile.upcomingMilestones.map((ms) => (
                    <li key={ms.id}>
                      <span className="font-medium text-foreground">{ms.title}</span>
                      {ms.dateIso ? ` (${ms.dateIso.slice(0, 10)})` : ""}
                    </li>
                  ))}
                </ul>
              </div>
            </div>

            <Separator />

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-3.5">
              <div className="flex items-start gap-2.5">
                <ShieldAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
                <div className="flex flex-col gap-0.5">
                  <p className="text-sm font-medium text-foreground">Revoke &amp; Erase Context</p>
                  <p className="text-xs text-muted-foreground">
                    Immediately revokes Google read-only tokens and deletes your profile &amp; build cards.
                  </p>
                </div>
              </div>
              <Button
                variant="destructive"
                size="sm"
                loading={snapshot.busyContext}
                onClick={() => void store.revokeContext()}
              >
                Revoke Google Access &amp; Purge Data
              </Button>
            </div>
          </>
        )}
      </div>
    </NativeDialog>
  );
}
