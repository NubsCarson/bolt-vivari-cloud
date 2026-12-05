import type {
  AgentContextInput,
  AgentRuntimeAdapter,
  AgentStreamEvent,
  ElizaOSRoomMapping,
  ElizaOSRuntimeAdapterContract,
  ElizaOSRuntimeConfig,
  ExtractContextProfileInput,
  ExtractContextProfileResult,
  PersonalContextProfile,
  PlanRepairInput,
} from "@repo/contracts";

export interface ElizaOSRoadmapDescriptor {
  readonly code: "ELIZA_OS_PHASE_2A_COMING_SOON";
  readonly phase: "Phase 2A";
  readonly runtime: "elizaOS/eliza";
  readonly plannedCapabilities: readonly string[];
}

export const ELIZA_OS_ROADMAP_DESCRIPTOR: ElizaOSRoadmapDescriptor = {
  code: "ELIZA_OS_PHASE_2A_COMING_SOON",
  phase: "Phase 2A",
  runtime: "elizaOS/eliza",
  plannedCapabilities: [
    "Workspace -> Eliza Room and User -> Entity mapping",
    "Persistent ContextProfileProvider + vector Memory across sessions",
    "Vivari filesystem, shell, preview, and cloud deploy mapped as Eliza Actions",
  ],
};

export class ElizaOSNotEnabledError extends Error {
  readonly code = "ELIZA_OS_PHASE_2A_COMING_SOON" as const;
  readonly descriptor: ElizaOSRoadmapDescriptor;

  constructor(operation: string) {
    super(
      `ElizaOS runtime (${operation}) is scheduled for Phase 2A. Attach a Phase 2A ElizaOS delegate or use PlatformGatewayAdapter.`,
    );
    this.name = "ElizaOSNotEnabledError";
    this.descriptor = ELIZA_OS_ROADMAP_DESCRIPTOR;
  }
}

export interface ElizaOSRuntimeStubOptions {
  readonly config?: Partial<ElizaOSRuntimeConfig>;
  readonly delegate?: AgentRuntimeAdapter;
}

const DEFAULT_ELIZA_CONFIG: ElizaOSRuntimeConfig = {
  characterId: "bolt-vivari-builder",
  plugins: ["@elizaos/plugin-vivari", "@elizaos/plugin-context-profile"],
  memoryNamespace: "bolt_vivari_cloud",
  enableAutonomousWorkflows: false,
};

export class ElizaOSRuntimeAdapterStub implements ElizaOSRuntimeAdapterContract {
  readonly id = "eliza_os" as const;
  readonly config: ElizaOSRuntimeConfig;
  private readonly delegate: AgentRuntimeAdapter | undefined;
  private readonly rooms = new Map<string, ElizaOSRoomMapping>();
  private readonly syncedProfiles = new Map<string, PersonalContextProfile>();

  constructor(options: ElizaOSRuntimeStubOptions = {}) {
    this.config = {
      ...DEFAULT_ELIZA_CONFIG,
      ...options.config,
    };
    this.delegate = options.delegate;
  }

  resolveRoom(userId: string, workspaceId: string): Promise<ElizaOSRoomMapping> {
    const key = `${userId}:${workspaceId}`;
    const existing = this.rooms.get(key);
    if (existing) {
      return Promise.resolve(existing);
    }
    const created: ElizaOSRoomMapping = {
      workspaceId,
      roomId: `eliza_room_${workspaceId}`,
      entityId: `eliza_entity_${userId}`,
    };
    this.rooms.set(key, created);
    return Promise.resolve(created);
  }

  syncPersonalContext(userId: string, profile: PersonalContextProfile): Promise<void> {
    this.syncedProfiles.set(userId, profile);
    return Promise.resolve();
  }

  getSyncedPersonalContext(userId: string): PersonalContextProfile | null {
    return this.syncedProfiles.get(userId) ?? null;
  }

  async *streamTurn(input: AgentContextInput): AsyncIterable<AgentStreamEvent> {
    await this.resolveRoom(input.userId, input.workspaceId);
    if (input.personalContext) {
      await this.syncPersonalContext(input.userId, input.personalContext);
    }
    if (!this.delegate) {
      yield {
        type: "error",
        code: ELIZA_OS_ROADMAP_DESCRIPTOR.code,
        message: new ElizaOSNotEnabledError("streamTurn").message,
        retryable: false,
      };
      yield { type: "done", finishReason: "stop" };
      return;
    }
    for await (const event of this.delegate.streamTurn(input)) {
      yield event;
    }
  }

  extractContextProfile(input: ExtractContextProfileInput): Promise<ExtractContextProfileResult> {
    if (!this.delegate) {
      return Promise.reject(new ElizaOSNotEnabledError("extractContextProfile"));
    }
    return this.delegate.extractContextProfile(input);
  }

  async *planRepair(input: PlanRepairInput): AsyncIterable<AgentStreamEvent> {
    if (!this.delegate) {
      yield {
        type: "error",
        code: ELIZA_OS_ROADMAP_DESCRIPTOR.code,
        message: new ElizaOSNotEnabledError("planRepair").message,
        retryable: false,
      };
      yield { type: "done", finishReason: "stop" };
      return;
    }
    for await (const event of this.delegate.planRepair(input)) {
      yield event;
    }
  }
}
