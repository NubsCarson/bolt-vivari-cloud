import type {
  ChatFileAction,
  GenerateGtmPlaybookRequest,
  GtmArtifact,
  GtmArtifactStatus,
  InjectStripePaywallRequest,
  InjectViralGrowthRequest,
  OperatorExecutionMode,
  OperatorGoal,
  StepOperatorGoalRequest,
  UpdateGrowthConfigRequest,
  UpsertTractionWeekRequest,
  Workspace,
} from "@repo/contracts";
import type { PlatformApiClient } from "../api/client.ts";
import { buildLocalFileTree } from "../vivari/bridge.ts";
import { changesByFileOps, withoutEnvValues } from "./project-saves.ts";
import { clearOpenProject } from "./project-work.ts";
import type { StoreKernel } from "./types.ts";

async function applyInjectedFileOps(
  kernel: StoreKernel,
  workspaceId: string,
  fileOps: readonly ChatFileAction[],
): Promise<void> {
  if (fileOps.length === 0) return;
  if (kernel.getState().activeWorkspace?.id === workspaceId) {
    const controller = await kernel.ensureStudioController();
    await controller.applyFileOps(fileOps);
    const nextSnap = await controller.exportSnapshot();
    kernel.setState({
      files: nextSnap.files,
      fileTree: buildLocalFileTree(nextSnap.files),
      selectedFilePath: fileOps[0]?.path ?? kernel.getState().selectedFilePath,
    });
  }
  await kernel.saves.saveVersion(workspaceId, changesByFileOps(fileOps));
}

async function resolveCurrentWorkspaceFiles(kernel: StoreKernel): Promise<Readonly<Record<string, string>>> {
  const controller = kernel.getStudioController();
  if (controller) {
    const exported = await controller.exportSnapshot();
    if (Object.keys(exported.files).length > 0) {
      return withoutEnvValues(exported.files);
    }
  }
  return withoutEnvValues(kernel.getState().files);
}

async function ensureWorkspaceForGoal(
  api: PlatformApiClient,
  kernel: StoreKernel,
  goalText: string,
): Promise<Workspace> {
  const current = kernel.getState();
  if (current.activeWorkspace) {
    if (current.route.kind !== "studio") {
      kernel.transitionToStudio(current.activeWorkspace.id, "STUDIO_READY");
    }
    return current.activeWorkspace;
  }
  const existing = current.workspaces[0];
  if (existing && current.route.kind === "studio") {
    kernel.setState({ activeWorkspace: existing });
    return existing;
  }
  const workspace = await api.createWorkspace({
    title: goalText.slice(0, 60),
    mode: "studio",
    seedPrompt: goalText,
  });
  await clearOpenProject(kernel);
  kernel.setState({
    workspaces: [workspace, ...current.workspaces.filter((w) => w.id !== workspace.id)],
    activeWorkspace: workspace,
    messages: [],
  });
  kernel.transitionToStudio(workspace.id, "STUDIO_READY");
  return workspace;
}

function mergeGoalIntoOverview(
  kernel: StoreKernel,
  goal: OperatorGoal,
  announcement: string,
): void {
  const snap = kernel.getState();
  const nextOverview = snap.growth.overview
    ? {
        ...snap.growth.overview,
        goal,
        metrics: {
          ...snap.growth.overview.metrics,
          activeGoalStatus: goal.status,
        },
      }
    : null;
  kernel.setState({
    growth: {
      ...snap.growth,
      overview: nextOverview,
      busyGoal: false,
    },
    announcement,
  });
}

function createGrowthKitActions(
  api: PlatformApiClient,
  kernel: StoreKernel,
  refreshPortfolio: () => Promise<void>,
  refreshWorkspaceGrowth: (workspaceId?: string) => Promise<void>,
) {
  const updateGrowthConfig = async (input: UpdateGrowthConfigRequest): Promise<void> => {
    const workspaceId = kernel.getState().activeWorkspace?.id;
    if (!workspaceId || !api.updateGrowthConfig) return;
    kernel.setState({
      growth: { ...kernel.getState().growth, busy: true },
      urgentAlert: null,
    });
    try {
      const config = await api.updateGrowthConfig(workspaceId, input);
      const cur = kernel.getState();
      kernel.setState({
        growth: {
          ...cur.growth,
          overview: cur.growth.overview ? { ...cur.growth.overview, config } : cur.growth.overview,
          ogRefreshNonce: cur.growth.ogRefreshNonce + 1,
          busy: false,
        },
        announcement: "Saved viral OG and attribution settings.",
      });
      await refreshPortfolio();
    } catch (err) {
      kernel.setState({
        growth: { ...kernel.getState().growth, busy: false },
        urgentAlert: err instanceof Error ? err.message : "Failed to save growth settings.",
      });
    }
  };

  const injectViralGrowth = async (input?: InjectViralGrowthRequest): Promise<void> => {
    const workspaceId = kernel.getState().activeWorkspace?.id;
    if (!workspaceId || !api.injectViralGrowth) return;
    kernel.setState({
      growth: { ...kernel.getState().growth, busy: true },
      urgentAlert: null,
    });
    try {
      const files = input?.files ?? (await resolveCurrentWorkspaceFiles(kernel));
      const result = await api.injectViralGrowth(workspaceId, { ...input, files });
      await applyInjectedFileOps(kernel, workspaceId, result.fileOps);
      const cur = kernel.getState();
      kernel.setState({
        growth: {
          ...cur.growth,
          lastViralResult: result,
          ogRefreshNonce: cur.growth.ogRefreshNonce + 1,
          busy: false,
        },
        announcement: `Injected dynamic OG card and Network badge (${result.fileOps.length} file ops).`,
      });
      await Promise.all([refreshWorkspaceGrowth(workspaceId), refreshPortfolio()]);
    } catch (err) {
      kernel.setState({
        growth: { ...kernel.getState().growth, busy: false },
        urgentAlert: err instanceof Error ? err.message : "Failed to inject viral OG kit.",
      });
    }
  };

  const injectStripePaywall = async (input: InjectStripePaywallRequest): Promise<void> => {
    const workspaceId = kernel.getState().activeWorkspace?.id;
    if (!workspaceId || !api.injectStripePaywall) return;
    kernel.setState({
      growth: { ...kernel.getState().growth, busy: true },
      urgentAlert: null,
    });
    try {
      const files = input.files ?? (await resolveCurrentWorkspaceFiles(kernel));
      const result = await api.injectStripePaywall(workspaceId, { ...input, files });
      await applyInjectedFileOps(kernel, workspaceId, result.fileOps);
      const cur = kernel.getState();
      kernel.setState({
        growth: {
          ...cur.growth,
          lastStripeResult: result,
          busy: false,
        },
        announcement: `Injected Stripe paywall kit ($${input.priceUsd} ${input.billingMode}).`,
      });
      await Promise.all([refreshWorkspaceGrowth(workspaceId), refreshPortfolio()]);
    } catch (err) {
      kernel.setState({
        growth: { ...kernel.getState().growth, busy: false },
        urgentAlert: err instanceof Error ? err.message : "Failed to inject Stripe paywall.",
      });
    }
  };

  const generateGtmPlaybook = async (input?: GenerateGtmPlaybookRequest): Promise<void> => {
    const workspaceId = kernel.getState().activeWorkspace?.id;
    if (!workspaceId || !api.generateGtmPlaybook) return;
    kernel.setState({
      growth: { ...kernel.getState().growth, busy: true },
      urgentAlert: null,
    });
    try {
      const response = await api.generateGtmPlaybook(workspaceId, input ?? {});
      const cur = kernel.getState();
      const nextOverview = cur.growth.overview
        ? { ...cur.growth.overview, artifacts: response.artifacts }
        : cur.growth.overview;
      kernel.setState({
        growth: {
          ...cur.growth,
          lastPlaybook: response.playbook,
          overview: nextOverview,
          busy: false,
        },
        announcement: `Generated GTM playbook with ${response.artifacts.length} reviewable drafts.`,
      });
      if (!nextOverview) {
        await refreshWorkspaceGrowth(workspaceId);
      }
    } catch (err) {
      kernel.setState({
        growth: { ...kernel.getState().growth, busy: false },
        urgentAlert: err instanceof Error ? err.message : "Failed to generate GTM playbook.",
      });
    }
  };

  const updateGtmArtifactStatus = async (
    artifactId: string,
    status: GtmArtifactStatus,
  ): Promise<void> => {
    const workspaceId = kernel.getState().activeWorkspace?.id;
    if (!workspaceId || !api.updateGtmArtifactStatus) return;
    kernel.setState({
      growth: { ...kernel.getState().growth, busy: true },
      urgentAlert: null,
    });
    try {
      const updated = await api.updateGtmArtifactStatus(workspaceId, artifactId, status);
      const cur = kernel.getState();
      const existing = cur.growth.overview?.artifacts ?? [];
      const nextArtifacts: readonly GtmArtifact[] = existing.some((item) => item.id === updated.id)
        ? existing.map((item) => (item.id === updated.id ? updated : item))
        : [updated, ...existing];
      const msg =
        status === "approved"
          ? "GTM draft approved for release."
          : status === "emulated_sent"
            ? "Simulated send recorded safely in Emulator Mode."
            : "GTM artifact status updated.";
      kernel.setState({
        growth: {
          ...cur.growth,
          overview: cur.growth.overview
            ? { ...cur.growth.overview, artifacts: nextArtifacts }
            : cur.growth.overview,
          busy: false,
        },
        announcement: msg,
      });
    } catch (err) {
      kernel.setState({
        growth: { ...kernel.getState().growth, busy: false },
        urgentAlert: err instanceof Error ? err.message : "Failed to update GTM artifact.",
      });
    }
  };

  const upsertTractionWeek = async (input: UpsertTractionWeekRequest): Promise<void> => {
    const workspaceId = kernel.getState().activeWorkspace?.id;
    if (!workspaceId || !api.upsertTractionWeek) return;
    kernel.setState({
      growth: { ...kernel.getState().growth, busy: true },
      urgentAlert: null,
    });
    try {
      const { metrics } = await api.upsertTractionWeek(workspaceId, input);
      const cur = kernel.getState();
      kernel.setState({
        growth: {
          ...cur.growth,
          overview: cur.growth.overview ? { ...cur.growth.overview, metrics } : cur.growth.overview,
          busy: false,
        },
        announcement: metrics.raiseReady
          ? `Logged week ${input.weekStartIso} — Breakout 6-week doubling target reached!`
          : `Logged traction metrics for week ${input.weekStartIso}.`,
      });
      await Promise.all([refreshWorkspaceGrowth(workspaceId), refreshPortfolio()]);
    } catch (err) {
      kernel.setState({
        growth: { ...kernel.getState().growth, busy: false },
        urgentAlert: err instanceof Error ? err.message : "Failed to save traction week.",
      });
    }
  };

  return {
    updateGrowthConfig,
    injectViralGrowth,
    injectStripePaywall,
    generateGtmPlaybook,
    updateGtmArtifactStatus,
    upsertTractionWeek,
  };
}

function createOperatorGoalActions(
  api: PlatformApiClient,
  kernel: StoreKernel,
  refreshPortfolio: () => Promise<void>,
  refreshWorkspaceGrowth: (workspaceId?: string) => Promise<void>,
) {
  const submitGoal = async (
    goalText: string,
    executionMode: OperatorExecutionMode = "emulator",
  ): Promise<void> => {
    const clean = goalText.trim();
    if (!clean) {
      kernel.setState({
        urgentAlert:
          "Add an objective after /goal (e.g. '/goal Get 500 users & prep YC/hackathon submission').",
      });
      return;
    }
    if (!api.createOperatorGoal) return;
    try {
      if (!kernel.getState().auth.authenticated) {
        await kernel.startDemoMode();
      }
      if (!kernel.getState().auth.authenticated) return;
      const workspace = await ensureWorkspaceForGoal(api, kernel, clean);
      kernel.setState({
        activeTab: "eliza_ceo",
        urgentAlert: null,
        growth: { ...kernel.getState().growth, busyGoal: true },
        announcement: "Decomposing company /goal into 5 autonomous workstreams.",
      });
      const goal = await api.createOperatorGoal(workspace.id, { goalText: clean, executionMode });
      mergeGoalIntoOverview(
        kernel,
        goal,
        `Eliza CEO plan active with ${goal.workstreams.length} workstreams (Emulator Mode).`,
      );
      if (!kernel.getState().growth.overview) {
        await refreshWorkspaceGrowth(workspace.id);
        mergeGoalIntoOverview(
          kernel,
          goal,
          `Eliza CEO plan active with ${goal.workstreams.length} workstreams (Emulator Mode).`,
        );
      }
      await refreshPortfolio();
    } catch (err) {
      kernel.setState({
        growth: { ...kernel.getState().growth, busyGoal: false },
        urgentAlert: err instanceof Error ? err.message : "Could not launch /goal operator.",
      });
    }
  };

  const approveOperatorTask = async (
    goalId: string,
    taskId: string,
    decision: "approve" | "skip",
  ): Promise<void> => {
    const workspaceId = kernel.getState().activeWorkspace?.id;
    if (!workspaceId || !api.approveOperatorTask) return;
    kernel.setState({
      growth: { ...kernel.getState().growth, busyGoal: true },
      urgentAlert: null,
    });
    try {
      const goal = await api.approveOperatorTask(workspaceId, { goalId, taskId, decision });
      mergeGoalIntoOverview(
        kernel,
        goal,
        decision === "approve"
          ? "Human approval gate cleared — ready to step Emulator."
          : "Operator task skipped.",
      );
      await refreshPortfolio();
    } catch (err) {
      kernel.setState({
        growth: { ...kernel.getState().growth, busyGoal: false },
        urgentAlert: err instanceof Error ? err.message : "Could not record approval decision.",
      });
    }
  };

  const stepOperatorGoal = async (
    goalId: string,
    input?: StepOperatorGoalRequest,
  ): Promise<void> => {
    const workspaceId = kernel.getState().activeWorkspace?.id;
    if (!workspaceId || !api.stepOperatorGoal) return;
    kernel.setState({
      growth: { ...kernel.getState().growth, busyGoal: true },
      urgentAlert: null,
    });
    try {
      const goal = await api.stepOperatorGoal(workspaceId, goalId, input);
      mergeGoalIntoOverview(
        kernel,
        goal,
        goal.investorDossier
          ? "Emulator step completed — Investor Dossier & Eliza Pitch Script updated."
          : "Emulator step executed and recorded in audit log.",
      );
      await refreshPortfolio();
    } catch (err) {
      kernel.setState({
        growth: { ...kernel.getState().growth, busyGoal: false },
        urgentAlert: err instanceof Error ? err.message : "Could not step operator goal.",
      });
    }
  };

  return { submitGoal, approveOperatorTask, stepOperatorGoal };
}

export function createGrowthActions(api: PlatformApiClient, kernel: StoreKernel) {
  const refreshPortfolio = async (): Promise<void> => {
    if (!kernel.getState().auth.authenticated || !api.getPortfolioSummary) return;
    try {
      const portfolio = await api.getPortfolioSummary();
      kernel.setState({
        growth: { ...kernel.getState().growth, portfolio },
      });
    } catch {
      return;
    }
  };

  const refreshWorkspaceGrowth = async (explicitWorkspaceId?: string): Promise<void> => {
    const workspaceId = explicitWorkspaceId ?? kernel.getState().activeWorkspace?.id;
    if (!workspaceId || !kernel.getState().auth.authenticated || !api.getWorkspaceGrowth) return;
    kernel.setState({
      growth: { ...kernel.getState().growth, busy: true },
    });
    try {
      const overview = await api.getWorkspaceGrowth(workspaceId);
      const cur = kernel.getState();
      kernel.setState({
        growth: {
          ...cur.growth,
          overview,
          busy: false,
        },
      });
    } catch {
      kernel.setState({
        growth: { ...kernel.getState().growth, busy: false },
      });
    }
  };

  return {
    refreshPortfolio,
    refreshWorkspaceGrowth,
    ...createGrowthKitActions(api, kernel, refreshPortfolio, refreshWorkspaceGrowth),
    ...createOperatorGoalActions(api, kernel, refreshPortfolio, refreshWorkspaceGrowth),
  };
}
