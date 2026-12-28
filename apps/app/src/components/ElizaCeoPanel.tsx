import { useState } from "react";
import {
  Bot,
  Check,
  CheckCircle2,
  ClipboardList,
  Copy,
  FileSpreadsheet,
  Play,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Video,
} from "lucide-react";
import type {
  OperatorGoal,
  OperatorTask,
  OperatorTaskStatus,
} from "@repo/contracts";
import {
  Alert,
  Badge,
  Button,
  Card,
  Label,
  ScrollArea,
  Separator,
  Textarea,
} from "@repo/ui";
import type { PlatformSnapshot, PlatformStore } from "../state/platform-store.ts";

export interface ElizaCeoPanelProps {
  readonly snapshot: PlatformSnapshot;
  readonly store: PlatformStore;
}

function copyTextSafe(text: string): void {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    void navigator.clipboard.writeText(text).catch(() => undefined);
  }
}

function taskStatusVariant(
  status: OperatorTaskStatus,
): "ok" | "warn" | "info" | "secondary" | "outline" {
  if (status === "completed" || status === "approved") return "ok";
  if (status === "awaiting_approval") return "warn";
  if (status === "emulated") return "info";
  if (status === "skipped") return "outline";
  return "secondary";
}

function sideEffectLabel(action: OperatorTask["sideEffectAction"]): string | null {
  if (action === "publish_x") return "Gate: Social Post";
  if (action === "send_outreach") return "Gate: Cold Outreach";
  if (action === "submit_accelerator") return "Gate: Accelerator App";
  if (action === "schedule_investor_call") return "Gate: Investor Call";
  return null;
}

function GoalLauncherCard({
  goal,
  appTitle,
  busyGoal,
  onLaunchGoal,
}: {
  readonly goal: OperatorGoal | null;
  readonly appTitle: string;
  readonly busyGoal: boolean;
  readonly onLaunchGoal: (goalText: string) => void;
}) {
  const [goalDraft, setGoalDraft] = useState(goal?.goalText ?? "");
  const exampleGoal = `Get 500 users for ${appTitle}`;

  return (
    <Card className="gap-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Bot className="size-4 text-primary" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-foreground">
            Eliza CEO · /goal Autonomous Operator
          </h2>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant="info">
            <ShieldCheck className="size-3" aria-hidden="true" />
            <span>Practice run · Nothing is real</span>
          </Badge>
          {goal && (
            <Badge variant={goal.status === "completed" ? "ok" : "warn"}>
              {goal.status.replace("_", " ")}
            </Badge>
          )}
        </div>
      </div>

      <Alert variant="info">
        <p className="text-xs leading-relaxed">
          This is a rehearsal. It writes the same plan for every goal and fills each step with an
          example result. It does not use AI, change your app, or post, email or call anyone. You
          can also start it by typing <span className="font-mono">/goal &lt;objective&gt;</span> in
          the chat.
        </p>
      </Alert>

      <form
        className="flex flex-col gap-2.5"
        onSubmit={(event) => {
          event.preventDefault();
          const clean = goalDraft.trim();
          if (!clean) return;
          onLaunchGoal(clean);
        }}
      >
        <Label htmlFor="eliza-goal-input">Company Objective</Label>
        <Textarea
          id="eliza-goal-input"
          rows={2}
          value={goalDraft}
          placeholder={exampleGoal}
          onChange={(event) => setGoalDraft(event.target.value)}
        />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setGoalDraft(exampleGoal)}
          >
            Use the example
          </Button>
          <Button
            type="submit"
            variant="primary"
            size="sm"
            loading={busyGoal}
            disabled={goalDraft.trim().length === 0}
          >
            <Sparkles className="size-3.5" aria-hidden="true" />
            <span>Launch /goal Plan</span>
          </Button>
        </div>
      </form>
    </Card>
  );
}

function WorkstreamPipelineCard({
  goal,
  busyGoal,
  store,
}: {
  readonly goal: OperatorGoal;
  readonly busyGoal: boolean;
  readonly store: PlatformStore;
}) {
  const orderedWorkstreams = [...goal.workstreams].sort((a, b) => a.order - b.order);

  return (
    <Card className="gap-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <h3 className="text-sm font-semibold text-foreground">
            5-Workstream Operator Pipeline
          </h3>
          <p className="text-xs text-muted-foreground">{goal.goalText}</p>
        </div>
        <Button
          type="button"
          variant="primary"
          size="sm"
          loading={busyGoal}
          disabled={goal.status === "completed"}
          onClick={() => void store.stepOperatorGoal(goal.id)}
        >
          <Play className="size-3.5" aria-hidden="true" />
          <span>Step Emulator</span>
        </Button>
      </div>

      <div className="flex flex-col gap-3">
        {orderedWorkstreams.map((ws) => (
          <div
            key={ws.id}
            className="flex flex-col gap-2 rounded-lg border border-border bg-muted/25 p-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Badge variant="outline" className="tabular-nums">
                  {ws.order}
                </Badge>
                <span className="text-xs font-semibold text-foreground">{ws.title}</span>
              </div>
              <span className="text-xs text-muted-foreground">{ws.summary}</span>
            </div>

            <ul className="flex flex-col gap-2">
              {ws.tasks.map((task) => {
                const gateLabel = sideEffectLabel(task.sideEffectAction);
                const needsHumanDecision =
                  task.requiresApproval && task.status === "awaiting_approval";
                return (
                  <li
                    key={task.id}
                    className="flex flex-col gap-2 rounded-md border border-border bg-card p-2.5 text-xs"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="flex flex-col gap-0.5">
                        <span className="font-semibold text-foreground">{task.title}</span>
                        <span className="text-muted-foreground">{task.description}</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {gateLabel && (
                          <Badge variant="warn">
                            <ShieldAlert className="size-3" aria-hidden="true" />
                            <span>{gateLabel}</span>
                          </Badge>
                        )}
                        <Badge variant={taskStatusVariant(task.status)}>
                          {task.status.replace("_", " ")}
                        </Badge>
                      </div>
                    </div>

                    {task.simulatedOutcome && (
                      <p className="rounded-md border border-border bg-muted/40 px-2.5 py-1.5 text-xs text-muted-foreground">
                        <span className="font-medium text-foreground">Example, not a real result: </span>
                        {task.simulatedOutcome}
                      </p>
                    )}

                    {needsHumanDecision && (
                      <div className="flex flex-wrap items-center justify-end gap-1.5 pt-1">
                        <Button
                          type="button"
                          variant="primary"
                          size="sm"
                          disabled={busyGoal}
                          onClick={() =>
                            void store.approveOperatorTask(goal.id, task.id, "approve")
                          }
                        >
                          <CheckCircle2 className="size-3.5" aria-hidden="true" />
                          <span>Approve Gate</span>
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={busyGoal}
                          onClick={() =>
                            void store.approveOperatorTask(goal.id, task.id, "skip")
                          }
                        >
                          Skip
                        </Button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
    </Card>
  );
}

function InvestorDossierPitchCard({ goal }: { readonly goal: OperatorGoal }) {
  const [copiedScript, setCopiedScript] = useState(false);
  const [copiedBluebox, setCopiedBluebox] = useState(false);
  const dossier = goal.investorDossier;
  const pitch = goal.pitchScript;

  if (!dossier && !pitch) {
    return null;
  }

  return (
    <Card className="gap-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <FileSpreadsheet className="size-4 text-primary" aria-hidden="true" />
          <h3 className="text-sm font-semibold text-foreground">
            Investor Dossier &amp; Eliza Video CEO Pitch Pack
          </h3>
        </div>
        <Badge variant="warn">
          <Video className="size-3" aria-hidden="true" />
          <span>Draft, check every number</span>
        </Badge>
      </div>

      {dossier && (
        <div className="flex flex-col gap-3 rounded-lg border border-border bg-muted/30 p-3 text-xs">
          <div className="flex flex-col gap-0.5">
            <span className="text-sm font-semibold text-foreground">{dossier.companyName}</span>
            <p className="text-muted-foreground">{dossier.oneLiner}</p>
          </div>
          <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded-md border border-border bg-card p-2">
              <dt className="text-muted-foreground">Active Users</dt>
              <dd className="font-semibold text-foreground tabular-nums">
                {dossier.activeUsers.toLocaleString()}
              </dd>
            </div>
            <div className="rounded-md border border-border bg-card p-2">
              <dt className="text-muted-foreground">MRR</dt>
              <dd className="font-semibold text-foreground tabular-nums">
                ${Math.round(dossier.mrrCents / 100).toLocaleString()}
              </dd>
            </div>
            <div className="rounded-md border border-border bg-card p-2">
              <dt className="text-muted-foreground">Growth / Streak</dt>
              <dd className="font-semibold text-foreground tabular-nums">
                {dossier.wowMultiplier != null ? `${dossier.wowMultiplier.toFixed(1)}x` : "n/a"} ·{" "}
                {dossier.doublingStreakWeeks}/6 wks
              </dd>
            </div>
            <div className="rounded-md border border-border bg-card p-2">
              <dt className="text-muted-foreground">Unit Economics</dt>
              <dd className="font-semibold text-foreground tabular-nums">
                {`$${dossier.unitEconomics.priceUsd}`} · {dossier.unitEconomics.grossMarginPct}% GM (assumed)
              </dd>
            </div>
          </dl>
          <p className="text-muted-foreground">{dossier.tractionSummary}</p>
          <p className="font-medium text-foreground">{dossier.raiseRecommendation}</p>
        </div>
      )}

      {pitch && (
        <div className="flex flex-col gap-3 text-xs">
          <Separator />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-col gap-0.5">
              <span className="font-semibold text-foreground">{pitch.presenterName}</span>
              <span className="text-muted-foreground">{pitch.disclosureLine}</span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  const fullScript = [
                    pitch.disclosureLine,
                    pitch.introScript,
                    ...pitch.demoCues,
                    pitch.closingAsk,
                  ].join("\n\n");
                  copyTextSafe(fullScript);
                  setCopiedScript(true);
                }}
              >
                {copiedScript ? (
                  <Check className="size-3.5 text-ok" aria-hidden="true" />
                ) : (
                  <Copy className="size-3.5" aria-hidden="true" />
                )}
                <span>{copiedScript ? "Script Copied" : "Copy Pitch Script"}</span>
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  copyTextSafe(JSON.stringify(pitch.blueboxHandoffPayload, null, 2));
                  setCopiedBluebox(true);
                }}
              >
                {copiedBluebox ? (
                  <Check className="size-3.5 text-ok" aria-hidden="true" />
                ) : (
                  <Copy className="size-3.5" aria-hidden="true" />
                )}
                <span>{copiedBluebox ? "Payload Copied" : "Copy Bluebox Payload"}</span>
              </Button>
            </div>
          </div>

          <p className="rounded-lg border border-border bg-background p-3 leading-relaxed text-foreground">
            {pitch.introScript}
          </p>

          {pitch.demoCues.length > 0 && (
            <div className="flex flex-col gap-1">
              <span className="font-semibold text-foreground">Live Demo Cues</span>
              <ol className="list-decimal space-y-1 pl-5 text-muted-foreground">
                {pitch.demoCues.map((cue) => (
                  <li key={cue}>{cue}</li>
                ))}
              </ol>
            </div>
          )}

          {pitch.objectionQa.length > 0 && (
            <div className="flex flex-col gap-2">
              <span className="font-semibold text-foreground">
                Investor Objection Q&amp;A ({pitch.objectionQa.length})
              </span>
              <div className="grid grid-cols-1 gap-2">
                {pitch.objectionQa.map((qa) => (
                  <div
                    key={qa.question}
                    className="flex flex-col gap-1 rounded-lg border border-border bg-background p-2.5"
                  >
                    <span className="font-semibold text-foreground">{qa.question}</span>
                    <span className="text-muted-foreground">{qa.answer}</span>
                    <Badge variant="outline" className="w-fit font-mono">
                      Proof: {qa.metricProof}
                    </Badge>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

function OperatorAuditLogCard({ goal }: { readonly goal: OperatorGoal }) {
  if (goal.auditLog.length === 0) return null;
  const entries = [...goal.auditLog].reverse();

  return (
    <Card className="gap-3 p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ClipboardList className="size-4 text-primary" aria-hidden="true" />
          <h3 className="text-sm font-semibold text-foreground">Practice Log</h3>
        </div>
        <Badge variant="outline" className="tabular-nums">
          {entries.length} events
        </Badge>
      </div>
      <ScrollArea className="max-h-56">
        <ul className="flex flex-col gap-2">
          {entries.map((entry) => (
            <li
              key={entry.id}
              className="flex flex-col gap-0.5 rounded-md border border-border bg-background px-3 py-2 text-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono font-semibold text-foreground">
                  [{entry.workstreamId}] {entry.action}
                </span>
                <Badge variant="secondary">{entry.mode}</Badge>
              </div>
              <span className="text-muted-foreground">{entry.outcome}</span>
            </li>
          ))}
        </ul>
      </ScrollArea>
    </Card>
  );
}

export function ElizaCeoPanel({ snapshot, store }: ElizaCeoPanelProps) {
  const { growth } = snapshot;
  const goal = growth.overview?.goal ?? null;

  return (
    <div className="flex flex-col gap-4">
      <GoalLauncherCard
        key={goal?.id ?? "none"}
        goal={goal}
        appTitle={snapshot.activeWorkspace?.title ?? "my app"}
        busyGoal={growth.busyGoal}
        onLaunchGoal={(goalText) => void store.submitGoal(goalText, "emulator")}
      />
      {goal && (
        <>
          <WorkstreamPipelineCard goal={goal} busyGoal={growth.busyGoal} store={store} />
          <InvestorDossierPitchCard goal={goal} />
          <OperatorAuditLogCard goal={goal} />
        </>
      )}
    </div>
  );
}
