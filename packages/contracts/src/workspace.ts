import type { ByokProvider, ModelLane, WorkspaceSummaryInput } from "./agent-runtime.ts";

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

export interface WorkspaceSnapshotPayload {
  readonly files: Readonly<Record<string, string>>;
}

export interface CreateWorkspaceInput {
  readonly title?: string;
  readonly mode?: WorkspaceMode;
  readonly templateId?: string;
  readonly suggestionId?: string;
  readonly seedPrompt?: string;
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
}

export interface RepairTurnRequest {
  readonly errorTrace: string;
  readonly relevantFiles: Readonly<Record<string, string>>;
  readonly attempt: number;
  readonly previewUrl?: string;
}
