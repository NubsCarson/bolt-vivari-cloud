import type { ByokProvider, ImageAttachment, ModelLane, WorkspaceSummaryInput } from "./agent-runtime.ts";

export type WorkspaceMode = "chat" | "studio";

export type WorkspaceRuntimeAdapterId = "platform_gateway" | "eliza_os";

export type WorkspaceCloudAdapterId = "supabase_vercel" | "eliza_cloud";

export type PreviewStatus = "idle" | "booting" | "ready" | "error" | "repairing";

export type StudioViewState =
  | "ANON_HOME"
  | "CHAT_HOME"
  | "CONTEXT_SYNCING"
  | "CHAT_HOME_PERSONALIZED"
  | "STUDIO_BOOTING"
  | "STUDIO_READY"
  | "STUDIO_BUILDING"
  | "AUTO_REPAIRING"
  | "STUDIO_ERROR_MANUAL"
  | "CLOUD_DEPLOYING"
  | "STUDIO_DEPLOYED";

export interface Workspace {
  readonly id: string;
  readonly userId: string;
  readonly orgId: string | null;
  readonly title: string;
  readonly mode: WorkspaceMode;
  readonly templateId: string | null;
  readonly runtimeAdapter: WorkspaceRuntimeAdapterId;
  readonly cloudAdapter: WorkspaceCloudAdapterId;
  readonly previewStatus: PreviewStatus;
  readonly lastSnapshotId: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export type ChatMessageRole = "user" | "assistant" | "system" | "tool";

export interface ChatFileAction {
  readonly op: "write" | "patch" | "delete";
  readonly path: string;
  readonly content?: string;
}

export interface ChatShellAction {
  readonly command: string;
  readonly cwd?: string;
}

export interface ChatMessageContent {
  readonly text: string;
  readonly attachments?: readonly ImageAttachment[];
  readonly fileOps?: readonly ChatFileAction[];
  readonly shellOps?: readonly ChatShellAction[];
  readonly repairAttempt?: number;
}

export interface ChatMessage {
  readonly id: string;
  readonly workspaceId: string;
  readonly role: ChatMessageRole;
  readonly content: ChatMessageContent;
  readonly modelId: string | null;
  readonly lane: ModelLane | null;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costMicroUsd: number;
  readonly creditsCharged: number;
  readonly createdAt: number;
}

export interface SnapshotManifestEntry {
  readonly sha256: string;
  readonly size: number;
}

export interface WorkspaceSnapshot {
  readonly id: string;
  readonly workspaceId: string;
  readonly manifest: Readonly<Record<string, SnapshotManifestEntry>>;
  readonly archiveBlobKey: string;
  readonly fileCount: number;
  readonly createdAt: number;
}

export type FreeWorkspaceMode = "starter" | "puter";

export interface WorkspaceSnapshotPayload {
  readonly files: Readonly<Record<string, string>>;
  readonly freeMode?: FreeWorkspaceMode;
  readonly freeStarter?: boolean;
}

export type SnapshotFileDiffKind = "added" | "modified" | "deleted";

export interface SnapshotFileDiffEntry {
  readonly path: string;
  readonly kind: SnapshotFileDiffKind;
  readonly linesAdded: number;
  readonly linesRemoved: number;
  readonly preview: string;
}

export interface WorkspaceSnapshotSummary {
  readonly id: string;
  readonly workspaceId: string;
  readonly version: number;
  readonly label: string;
  readonly fileCount: number;
  readonly createdAt: number;
  readonly isLatest: boolean;
}

export interface WorkspaceSnapshotListResponse {
  readonly workspaceId: string;
  readonly snapshots: readonly WorkspaceSnapshotSummary[];
}

export interface WorkspaceSnapshotDetailResponse {
  readonly snapshot: WorkspaceSnapshotSummary;
  readonly previousSnapshotId: string | null;
  readonly files: Readonly<Record<string, string>>;
  readonly diffs: readonly SnapshotFileDiffEntry[];
}

export interface WorkspaceSnapshotRestoreResponse {
  readonly workspace: Workspace;
  readonly restoredFromSnapshotId: string;
  readonly snapshot: WorkspaceSnapshotSummary;
  readonly files: Readonly<Record<string, string>>;
}

export interface EnhancePromptRequest {
  readonly prompt: string;
  readonly workspaceId?: string;
  readonly stack?: string;
  readonly freeStarter?: boolean;
}

export interface EnhancePromptResponse {
  readonly enhancedPrompt: string;
  readonly provider: string;
  readonly mode: "live" | "demo";
}

export interface CreateWorkspaceInput {
  readonly title?: string;
  readonly mode?: WorkspaceMode;
  readonly templateId?: string;
  readonly suggestionId?: string;
  readonly seedPrompt?: string;
  readonly freeMode?: FreeWorkspaceMode;
  readonly freeStarter?: boolean;
}

export interface WorkspaceDetailResponse {
  readonly workspace: Workspace;
  readonly messages: readonly ChatMessage[];
  readonly latestSnapshot: WorkspaceSnapshot | null;
}

export interface ChatTurnRequest {
  readonly prompt: string;
  readonly lane?: ModelLane;
  readonly mode?: WorkspaceMode;
  readonly workspaceSummary?: WorkspaceSummaryInput;
  readonly preferByokProvider?: ByokProvider;
  readonly attachments?: readonly ImageAttachment[];
  readonly freeStarter?: boolean;
}

export interface RepairTurnRequest {
  readonly errorTrace: string;
  readonly relevantFiles: Readonly<Record<string, string>>;
  readonly attempt: number;
  readonly previewUrl?: string;
  readonly preferByokProvider?: ByokProvider;
  readonly freeStarter?: boolean;
}

export interface SyncWorkspaceMessagesRequest {
  readonly userContent: string;
  readonly assistantContent: string;
  readonly modelLabel: string;
  readonly actions?: {
    readonly fileOps?: readonly ChatFileAction[];
    readonly shellOps?: readonly ChatShellAction[];
  };
  readonly mode?: WorkspaceMode;
}

export interface SyncWorkspaceMessagesResponse {
  readonly userMessage: ChatMessage;
  readonly assistantMessage: ChatMessage;
  readonly workspaceMode: WorkspaceMode;
}
