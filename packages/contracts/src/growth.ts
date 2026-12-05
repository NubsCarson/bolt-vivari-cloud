import type { ChatFileAction, WorkspaceMode } from "./workspace.ts";

export type ViralOgAccent = "cobalt" | "emerald" | "amber" | "violet" | "slate";

export type StripePaywallBillingMode = "subscription" | "one_time";

export interface ViralGrowthConfig {
  readonly workspaceId: string;
  readonly ogTitle: string;
  readonly ogTagline: string;
  readonly ogAccent: ViralOgAccent;
  readonly metricBadge?: string | null;
  readonly attributionEnabled: boolean;
  readonly networkOptIn: boolean;
  readonly referralCode: string;
  readonly appOrigin?: string;
  readonly liveUrl?: string | null;
}

export interface WorkspaceGrowthConfigRecord {
  readonly workspaceId: string;
  readonly userId: string;
  readonly ogTitle: string;
  readonly ogTagline: string;
  readonly ogAccent: ViralOgAccent;
  readonly attributionEnabled: boolean;
  readonly networkOptIn: boolean;
  readonly referralCode: string;
  readonly stripePriceUsd: number | null;
  readonly stripeBillingMode: StripePaywallBillingMode | null;
  readonly updatedAt: number;
}

export interface ViralInjectionResult {
  readonly framework: "nextjs" | "vite" | "remix" | "astro" | "static";
  readonly ogCardSvg: string;
  readonly ogImagePath: string;
  readonly referralPath: string;
  readonly updatedFiles: Readonly<Record<string, string>>;
  readonly fileOps: readonly ChatFileAction[];
}

export interface StripePaywallKitConfig {
  readonly priceUsd: number;
  readonly billingMode: StripePaywallBillingMode;
  readonly productName: string;
  readonly currency?: string;
  readonly features?: readonly string[];
}

export interface StripePaywallInjectionResult {
  readonly framework: "nextjs" | "vite" | "remix" | "astro" | "static";
  readonly fileOps: readonly ChatFileAction[];
  readonly updatedFiles: Readonly<Record<string, string>>;
  readonly requiredEnvKeys: readonly string[];
  readonly envTemplate: Readonly<Record<string, string>>;
  readonly summary: string;
}

export type GtmArtifactKind =
  | "icp_playbook"
  | "social_post"
  | "cold_outreach"
  | "accelerator_app"
  | "investor_dossier"
  | "pitch_script";

export type GtmArtifactStatus = "draft" | "approved" | "emulated_sent" | "archived";

export interface GtmIcpPersona {
  readonly id: string;
  readonly name: string;
  readonly role: string;
  readonly painPoint: string;
  readonly buyingTrigger: string;
  readonly channels: readonly string[];
}

export interface GtmSinglePlayerHook {
  readonly id: string;
  readonly title: string;
  readonly promise: string;
  readonly timeToValue: string;
}

export interface GtmLaunchDraft {
  readonly channel: "x" | "hn" | "reddit" | "linkedin";
  readonly headline: string;
  readonly body: string;
  readonly cta: string;
}

export interface GtmOutreachTemplate {
  readonly id: string;
  readonly targetSegment: string;
  readonly subject: string;
  readonly body: string;
}

export interface GtmAcceleratorTarget {
  readonly id: string;
  readonly program: string;
  readonly fitReason: string;
  readonly deadlineHint: string;
  readonly pitchAngle: string;
}

export interface GtmPlaybook {
  readonly workspaceId: string;
  readonly productName: string;
  readonly positioning: string;
  readonly icpPersonas: readonly GtmIcpPersona[];
  readonly singlePlayerHooks: readonly GtmSinglePlayerHook[];
  readonly launchDrafts: readonly GtmLaunchDraft[];
  readonly outreachTemplates: readonly GtmOutreachTemplate[];
  readonly acceleratorTargets: readonly GtmAcceleratorTarget[];
  readonly generatedAt: number;
}

export interface GtmArtifact {
  readonly id: string;
  readonly workspaceId: string;
  readonly userId: string;
  readonly kind: GtmArtifactKind;
  readonly title: string;
  readonly content: Readonly<Record<string, unknown>>;
  readonly status: GtmArtifactStatus;
  readonly approvalRequired: boolean;
  readonly approvedAt: number | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface GrowthTractionWeek {
  readonly id: string;
  readonly workspaceId: string;
  readonly userId: string;
  readonly weekStartIso: string;
  readonly activeUsers: number;
  readonly newSignups: number;
  readonly referralClicks: number;
  readonly mrrCents: number;
  readonly notes: string;
  readonly createdAt: number;
}

export type BreakoutStatus = "seed" | "traction" | "breakout";

export type OperatorExecutionMode = "emulator" | "live_gated";

export type OperatorWorkstreamId =
  | "build"
  | "monetize"
  | "viral_asset"
  | "audience_gtm"
  | "fundraise_dossier";

export type OperatorTaskStatus =
  | "pending"
  | "awaiting_approval"
  | "approved"
  | "completed"
  | "emulated"
  | "skipped";

export type OperatorGoalStatus = "active" | "awaiting_approval" | "completed" | "paused";

export type OperatorSideEffectAction =
  | "none"
  | "publish_x"
  | "send_outreach"
  | "submit_accelerator"
  | "schedule_investor_call";

export interface OperatorTask {
  readonly id: string;
  readonly workstreamId: OperatorWorkstreamId;
  readonly title: string;
  readonly description: string;
  readonly status: OperatorTaskStatus;
  readonly requiresApproval: boolean;
  readonly sideEffectAction: OperatorSideEffectAction;
  readonly simulatedOutcome?: string | null;
  readonly artifactId?: string | null;
  readonly completedAt?: number | null;
}

export interface OperatorWorkstream {
  readonly id: OperatorWorkstreamId;
  readonly title: string;
  readonly summary: string;
  readonly order: number;
  readonly tasks: readonly OperatorTask[];
}

export interface OperatorAuditEntry {
  readonly id: string;
  readonly timestamp: number;
  readonly workstreamId: OperatorWorkstreamId;
  readonly taskId: string | null;
  readonly action: string;
  readonly mode: OperatorExecutionMode;
  readonly outcome: string;
}

export interface InvestorUnitEconomics {
  readonly priceUsd: number;
  readonly billingMode: StripePaywallBillingMode;
  readonly estimatedLtvUsd: number;
  readonly grossMarginPct: number;
}

export interface InvestorDossier {
  readonly workspaceId: string;
  readonly companyName: string;
  readonly oneLiner: string;
  readonly tractionSummary: string;
  readonly wowMultiplier: number | null;
  readonly doublingStreakWeeks: number;
  readonly mrrCents: number;
  readonly activeUsers: number;
  readonly unitEconomics: InvestorUnitEconomics;
  readonly gtmLoopSummary: string;
  readonly raiseRecommendation: string;
  readonly generatedAt: number;
}

export interface ElizaPitchObjectionQa {
  readonly question: string;
  readonly answer: string;
  readonly metricProof: string;
}

export interface ElizaPitchScript {
  readonly workspaceId: string;
  readonly presenterName: string;
  readonly disclosureLine: string;
  readonly introScript: string;
  readonly demoCues: readonly string[];
  readonly objectionQa: readonly ElizaPitchObjectionQa[];
  readonly closingAsk: string;
  readonly blueboxHandoffPayload: Readonly<Record<string, unknown>>;
  readonly generatedAt: number;
}

export interface OperatorGoal {
  readonly id: string;
  readonly workspaceId: string;
  readonly userId: string;
  readonly goalText: string;
  readonly status: OperatorGoalStatus;
  readonly executionMode: OperatorExecutionMode;
  readonly workstreams: readonly OperatorWorkstream[];
  readonly auditLog: readonly OperatorAuditEntry[];
  readonly investorDossier?: InvestorDossier | null;
  readonly pitchScript?: ElizaPitchScript | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface PortfolioAppMetrics {
  readonly workspaceId: string;
  readonly title: string;
  readonly mode: WorkspaceMode;
  readonly liveUrl: string | null;
  readonly ogImageUrl: string;
  readonly referralUrl: string;
  readonly referralCode: string;
  readonly latestActiveUsers: number;
  readonly latestNewSignups: number;
  readonly totalReferralClicks: number;
  readonly latestMrrCents: number;
  readonly wowMultiplier: number | null;
  readonly doublingStreakWeeks: number;
  readonly doublingTargetWeeks: number;
  readonly breakoutStatus: BreakoutStatus;
  readonly raiseReady: boolean;
  readonly activeGoalStatus: OperatorGoalStatus | null;
  readonly weeks: readonly GrowthTractionWeek[];
  readonly updatedAt: number;
}

export interface PortfolioSummaryResponse {
  readonly apps: readonly PortfolioAppMetrics[];
  readonly breakoutAppId: string | null;
  readonly totalActiveUsers: number;
  readonly totalReferralClicks: number;
  readonly totalMrrCents: number;
  readonly raiseReadyCount: number;
}

export interface ReferralEventRecord {
  readonly id: string;
  readonly workspaceId: string;
  readonly referralCode: string;
  readonly source: string;
  readonly createdAt: number;
}

export interface UpdateGrowthConfigRequest {
  readonly ogTitle?: string;
  readonly ogTagline?: string;
  readonly ogAccent?: ViralOgAccent;
  readonly attributionEnabled?: boolean;
  readonly networkOptIn?: boolean;
  readonly stripePriceUsd?: number | null;
  readonly stripeBillingMode?: StripePaywallBillingMode | null;
}

export interface InjectViralGrowthRequest {
  readonly files?: Readonly<Record<string, string>>;
  readonly ogTitle?: string;
  readonly ogTagline?: string;
  readonly ogAccent?: ViralOgAccent;
  readonly metricBadge?: string | null;
  readonly attributionEnabled?: boolean;
  readonly networkOptIn?: boolean;
}

export interface InjectStripePaywallRequest {
  readonly files?: Readonly<Record<string, string>>;
  readonly priceUsd: number;
  readonly billingMode: StripePaywallBillingMode;
  readonly productName: string;
  readonly currency?: string;
  readonly features?: readonly string[];
}

export interface GenerateGtmPlaybookRequest {
  readonly productName?: string;
  readonly targetAudience?: string;
  readonly priceUsd?: number;
  readonly billingMode?: StripePaywallBillingMode;
}

export interface UpdateGtmArtifactStatusRequest {
  readonly status: GtmArtifactStatus;
}

export interface UpsertTractionWeekRequest {
  readonly weekStartIso: string;
  readonly activeUsers: number;
  readonly newSignups: number;
  readonly referralClicks: number;
  readonly mrrCents: number;
  readonly notes?: string;
}

export interface CreateOperatorGoalRequest {
  readonly goalText: string;
  readonly executionMode?: OperatorExecutionMode;
}

export interface StepOperatorGoalRequest {
  readonly goalId?: string;
  readonly workstreamId?: OperatorWorkstreamId;
  readonly taskId?: string;
}

export interface ApproveOperatorTaskRequest {
  readonly goalId: string;
  readonly taskId: string;
  readonly decision: "approve" | "skip";
}

export interface WorkspaceGrowthOverviewResponse {
  readonly config: WorkspaceGrowthConfigRecord;
  readonly metrics: PortfolioAppMetrics;
  readonly artifacts: readonly GtmArtifact[];
  readonly goal: OperatorGoal | null;
  readonly referralClickCount: number;
}
