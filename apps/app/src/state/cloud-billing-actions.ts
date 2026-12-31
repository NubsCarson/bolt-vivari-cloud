import {
  formatBillingDay,
  TIER_DEFINITIONS,
  type ByokProvider,
  type DatabaseSummary,
  type SqlMigrationInput,
  type SubscriptionTier,
  type TopUpPackId,
  type VibeCloudBackendCapability,
} from "@repo/contracts";
import type {
  CloudStatusResponse,
  PlatformApiClient,
  VibeCloudConnectInput,
} from "../api/client.ts";
import { withoutEnvValues } from "./project-saves.ts";
import {
  DEFAULT_VIBECLOUD_CAPABILITIES,
  type GitHubDeployState,
  type StoreKernel,
} from "./types.ts";

function buildReturnUrl(bought: "plan" | "topup"): string {
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  return `${origin}/billing/return?bought=${bought}`;
}

function createBillingActions(api: PlatformApiClient, kernel: StoreKernel) {
  const refreshBilling = async (): Promise<void> => {
    if (!kernel.getState().auth.authenticated) return;
    kernel.setState({ busyBilling: true });
    try {
      const billing = await api.getBillingSummary();
      kernel.setState({
        billing,
        auth: { ...kernel.getState().auth, billing: billing.summary },
        busyBilling: false,
      });
    } catch {
      kernel.setState({ busyBilling: false });
    }
  };

  const checkoutSubscription = async (tier: Exclude<SubscriptionTier, "free">): Promise<void> => {
    kernel.setState({ busyBilling: true, urgentAlert: null, planChange: null, billingDone: null });
    try {
      const returnUrl = buildReturnUrl("plan");
      const result = await api.createCheckout({ kind: "subscription", tier, returnUrl });
      if (result.mode === "stripe_redirect" && result.url) {
        window.location.assign(result.url);
        return;
      }
      if (result.mode === "plan_change" && result.quote) {
        kernel.setState({ busyBilling: false, planChange: result.quote });
        return;
      }
      await refreshBilling();
      kernel.setState({
        busyBilling: false,
        quotaBlocked: null,
        announcement: `You are on the ${TIER_DEFINITIONS[tier].displayName} plan now.`,
      });
    } catch (err) {
      kernel.setState({
        busyBilling: false,
        urgentAlert: err instanceof Error ? err.message : "Checkout failed.",
      });
    }
  };

  const confirmPlanChange = async (): Promise<void> => {
    const quote = kernel.getState().planChange;
    if (!quote || !api.changePlan) return;
    kernel.setState({ busyBilling: true, urgentAlert: null });
    try {
      const result = await api.changePlan({
        tier: quote.toTier,
        quotedAt: quote.quotedAt,
        dueTodayCents: quote.dueTodayCents,
      });
      if (result.mode === "stripe_redirect" && result.url) {
        window.location.assign(result.url);
        return;
      }
      await refreshBilling();
      const name = TIER_DEFINITIONS[quote.toTier].displayName;
      const done =
        quote.creditTodayCents > 0
          ? `Payment received. You are on ${name} now. Your new credit shows here in about a minute.`
          : quote.fromTier === quote.toTier
            ? `Done. You keep ${name}.`
            : `Done. Your plan changes to ${name} on ${formatBillingDay(quote.renewsAt)}.`;
      kernel.setState({ busyBilling: false, planChange: null, billingDone: done });
    } catch (err) {
      kernel.setState({
        busyBilling: false,
        planChange: null,
        urgentAlert: err instanceof Error ? err.message : "Your plan was not changed. Please try again.",
      });
      void refreshBilling();
    }
  };

  const checkoutTopUp = async (packId: TopUpPackId): Promise<void> => {
    kernel.setState({ busyBilling: true, urgentAlert: null, billingDone: null });
    try {
      const returnUrl = buildReturnUrl("topup");
      const result = await api.createCheckout({ kind: "topup", packId, returnUrl });
      if (result.mode === "stripe_redirect" && result.url) {
        window.location.assign(result.url);
        return;
      }
      await refreshBilling();
      kernel.setState({
        busyBilling: false,
        quotaBlocked: null,
        announcement: "Your extra credit was added.",
      });
    } catch (err) {
      kernel.setState({
        busyBilling: false,
        urgentAlert: err instanceof Error ? err.message : "Top-up checkout failed.",
      });
    }
  };

  const openBillingPortal = async (): Promise<void> => {
    kernel.setState({ busyBilling: true, urgentAlert: null });
    try {
      const returnUrl = typeof window !== "undefined" ? window.location.href : "/";
      const result = await api.createBillingPortal(returnUrl);
      if (result.mode === "stripe_redirect" && result.url) {
        window.location.assign(result.url);
        return;
      }
      kernel.setState({
        busyBilling: false,
        announcement: result.message ?? "Demo billing portal active inline.",
      });
    } catch (err) {
      kernel.setState({
        busyBilling: false,
        urgentAlert: err instanceof Error ? err.message : "Unable to open billing portal.",
      });
    }
  };

  const setMonthlySpendCap = async (monthlyCapCents: number | null): Promise<void> => {
    if (!api.updateSpendCap) return;
    kernel.setState({ busyBilling: true, urgentAlert: null });
    try {
      const updated = await api.updateSpendCap(monthlyCapCents);
      kernel.setState({
        billing: updated,
        auth: { ...kernel.getState().auth, billing: updated.summary },
        busyBilling: false,
        quotaBlocked: null,
        announcement:
          monthlyCapCents === null
            ? "Removed hard monthly spend cap."
            : `Updated hard monthly spend cap to $${(monthlyCapCents / 100).toFixed(2)}.`,
      });
    } catch (err) {
      kernel.setState({
        busyBilling: false,
        urgentAlert: err instanceof Error ? err.message : "Failed to update spend cap.",
      });
    }
  };

  return {
    refreshBilling,
    checkoutSubscription,
    confirmPlanChange,
    cancelPlanChange: () => kernel.setState({ planChange: null }),
    dismissBillingReturn: () => {
      if (typeof window !== "undefined" && window.location.pathname === "/billing/return") {
        window.history.replaceState({}, "", "/");
      }
      kernel.setState({ billingReturn: null });
    },
    checkoutTopUp,
    openBillingPortal,
    setMonthlySpendCap,
  };
}

function createVibeCloudBackendActions(api: PlatformApiClient, kernel: StoreKernel) {
  const toggleVibeCloudCapability = (capability: VibeCloudBackendCapability): void => {
    const cur = kernel.getState().cloud;
    const prev = cur.vibecloud.backendCapabilities;
    const exists = prev.includes(capability);
    const next = exists ? prev.filter((item) => item !== capability) : [...prev, capability];
    kernel.setState({
      cloud: {
        ...cur,
        vibecloud: {
          ...cur.vibecloud,
          backendCapabilities: next,
          backendEnabled: next.length > 0,
          backendError: null,
        },
      },
    });
  };

  const setVibeCloudBackendEnabled = (enabled: boolean): void => {
    const cur = kernel.getState().cloud;
    const nextCapabilities =
      enabled && cur.vibecloud.backendCapabilities.length === 0
        ? DEFAULT_VIBECLOUD_CAPABILITIES
        : cur.vibecloud.backendCapabilities;
    kernel.setState({
      cloud: {
        ...cur,
        vibecloud: {
          ...cur.vibecloud,
          backendEnabled: enabled,
          backendCapabilities: nextCapabilities,
          backendError: null,
        },
      },
    });
  };

  const provisionVibeCloudBackend = async (projectName?: string): Promise<void> => {
    if (!api.provisionVibeCloudBackend) return;
    const snap = kernel.getState();
    const workspaceId = snap.activeWorkspace?.id ?? "sandbox";
    const resolvedName = projectName?.trim() || snap.activeWorkspace?.title || "vibecel-app";
    const capabilities =
      snap.cloud.vibecloud.backendCapabilities.length > 0
        ? snap.cloud.vibecloud.backendCapabilities
        : DEFAULT_VIBECLOUD_CAPABILITIES;

    kernel.setState({
      cloud: {
        ...snap.cloud,
        vibecloud: {
          ...snap.cloud.vibecloud,
          backendBusy: true,
          backendError: null,
        },
      },
    });

    try {
      const result = await api.provisionVibeCloudBackend({
        workspaceId,
        projectName: resolvedName,
        capabilities,
      });
      await kernel.applyEnvToWorkspace(result.envVars);
      const current = kernel.getState();
      kernel.setState({
        cloud: {
          ...current.cloud,
          vibecloud: {
            ...current.cloud.vibecloud,
            backendEnabled: true,
            backendCapabilities: result.capabilities,
            backend: result,
            backendOverview: result.overview,
            backendBusy: false,
            backendError: null,
          },
        },
        announcement: `Provisioned VibeCloud Managed Backend (${result.mode}) and synced ${String(Object.keys(result.envVars).length)} env vars to .env.local.`,
      });
    } catch (err) {
      const current = kernel.getState();
      const message =
        err instanceof Error ? err.message : "Failed to provision VibeCloud Managed Backend.";
      kernel.setState({
        cloud: {
          ...current.cloud,
          vibecloud: {
            ...current.cloud.vibecloud,
            backendBusy: false,
            backendError: message,
          },
        },
      });
    }
  };

  const refreshVibeCloudBackendOverview = async (): Promise<void> => {
    if (!kernel.getState().auth.authenticated || !api.getVibeCloudBackendOverview) return;
    const workspaceId = kernel.getState().activeWorkspace?.id;
    if (!workspaceId) return;
    const cur = kernel.getState().cloud;
    kernel.setState({
      cloud: {
        ...cur,
        vibecloud: { ...cur.vibecloud, backendBusy: true },
      },
    });
    try {
      const res = await api.getVibeCloudBackendOverview(workspaceId);
      const after = kernel.getState().cloud;
      kernel.setState({
        cloud: {
          ...after,
          vibecloud: {
            ...after.vibecloud,
            backendCapabilities: res.backend?.capabilities ?? after.vibecloud.backendCapabilities,
            backendOverview: res.overview,
            backendBusy: false,
          },
        },
      });
    } catch {
      const after = kernel.getState().cloud;
      kernel.setState({
        cloud: {
          ...after,
          vibecloud: { ...after.vibecloud, backendBusy: false },
        },
      });
    }
  };

  return {
    toggleVibeCloudCapability,
    setVibeCloudBackendEnabled,
    provisionVibeCloudBackend,
    refreshVibeCloudBackendOverview,
  };
}

function createVibeCloudActions(
  api: PlatformApiClient,
  kernel: StoreKernel,
  refreshCloud: () => Promise<void>,
) {
  const refreshVibeCloud = async (): Promise<void> => {
    if (!kernel.getState().auth.authenticated || !api.getVibeCloudStatus) return;
    kernel.setState({
      cloud: {
        ...kernel.getState().cloud,
        vibecloud: { ...kernel.getState().cloud.vibecloud, busy: true },
      },
    });
    try {
      const data = await api.getVibeCloudStatus();
      const cur = kernel.getState().cloud;
      kernel.setState({
        cloud: {
          ...cur,
          vibecloud: {
            ...cur.vibecloud,
            status: data.probe,
            connection: data.connection,
            busy: false,
          },
        },
      });
    } catch {
      const cur = kernel.getState().cloud;
      kernel.setState({
        cloud: {
          ...cur,
          vibecloud: { ...cur.vibecloud, busy: false },
        },
      });
    }
  };

  const connectVibeCloud = async (input: VibeCloudConnectInput): Promise<void> => {
    if (!api.connectVibeCloud) return;
    const cur = kernel.getState().cloud;
    kernel.setState({
      cloud: { ...cur, vibecloud: { ...cur.vibecloud, busy: true, deployError: null } },
      urgentAlert: null,
    });
    try {
      const res = await api.connectVibeCloud(input);
      const after = kernel.getState().cloud;
      kernel.setState({
        cloud: {
          ...after,
          vibecloud: {
            ...after.vibecloud,
            connection: res.connection,
            status: res.probe ?? after.vibecloud.status,
            busy: false,
          },
        },
        announcement: "Connected VibeCloud control plane.",
      });
      await refreshCloud();
    } catch (err) {
      const after = kernel.getState().cloud;
      kernel.setState({
        cloud: { ...after, vibecloud: { ...after.vibecloud, busy: false } },
        urgentAlert: err instanceof Error ? err.message : "Failed to connect VibeCloud.",
      });
    }
  };

  const disconnectVibeCloud = async (): Promise<void> => {
    if (!api.disconnectVibeCloud) return;
    const cur = kernel.getState().cloud;
    kernel.setState({
      cloud: { ...cur, vibecloud: { ...cur.vibecloud, busy: true } },
    });
    try {
      await api.disconnectVibeCloud();
      const after = kernel.getState().cloud;
      kernel.setState({
        cloud: {
          ...after,
          vibecloud: { ...after.vibecloud, connection: null, busy: false },
        },
        announcement: "Disconnected VibeCloud token.",
      });
      await refreshCloud();
    } catch {
      const after = kernel.getState().cloud;
      kernel.setState({
        cloud: { ...after, vibecloud: { ...after.vibecloud, busy: false } },
      });
    }
  };

  const deployToVibeCloud = async (
    projectName: string,
    includeSupabaseEnv = true,
  ): Promise<void> => {
    if (!api.deployVibeCloud) return;
    const snap = kernel.getState();
    const workspaceId = snap.activeWorkspace?.id ?? "sandbox";
    kernel.setState({
      viewState: snap.route.kind === "studio" ? "CLOUD_DEPLOYING" : snap.viewState,
      cloud: {
        ...snap.cloud,
        vibecloud: {
          ...snap.cloud.vibecloud,
          busy: true,
          deployError: null,
        },
      },
    });
    try {
      const controller = kernel.getStudioController();
      const files = withoutEnvValues(controller ? (await controller.exportSnapshot()).files : kernel.getState().files);
      const binding = kernel.getState().cloud.activeDbBinding;
      const vcState = kernel.getState().cloud.vibecloud;
      const shouldProvisionBackend =
        vcState.backendEnabled && vcState.backendCapabilities.length > 0;
      const env = {
        ...kernel.getState().envVars,
        ...(includeSupabaseEnv ? (binding?.publicEnv ?? {}) : {}),
      };
      const { result, backend } = await api.deployVibeCloud({
        workspaceId,
        projectName,
        files,
        includeSupabaseEnv,
        ...(includeSupabaseEnv && binding ? { supabaseProjectId: binding.projectId } : {}),
        ...(shouldProvisionBackend
          ? {
              provisionBackend: true,
              backendCapabilities: vcState.backendCapabilities,
            }
          : {}),
        env,
      });
      if (backend?.envVars) {
        await kernel.applyEnvToWorkspace(backend.envVars);
      }
      const current = kernel.getState();
      kernel.setState({
        cloud: {
          ...current.cloud,
          vibecloud: {
            ...current.cloud.vibecloud,
            lastDeploy: result,
            ...(backend
              ? {
                  backend,
                  backendOverview: backend.overview,
                  backendCapabilities: backend.capabilities,
                  backendError: null,
                }
              : {}),
            deployError: null,
            busy: false,
          },
        },
        viewState:
          result.status === "ready" && current.route.kind === "studio"
            ? "STUDIO_DEPLOYED"
            : current.viewState,
        announcement: `Deployed to VibeCloud: ${result.liveUrl}`,
      });
    } catch (err) {
      const current = kernel.getState();
      const message = err instanceof Error ? err.message : "VibeCloud deployment failed.";
      kernel.setState({
        cloud: {
          ...current.cloud,
          vibecloud: {
            ...current.cloud.vibecloud,
            busy: false,
            deployError: message,
          },
        },
        viewState: current.route.kind === "studio" ? "STUDIO_READY" : current.viewState,
      });
    }
  };

  return {
    refreshVibeCloud,
    connectVibeCloud,
    disconnectVibeCloud,
    deployToVibeCloud,
  };
}

export function deriveGitHubDeployState(
  status: CloudStatusResponse,
  prev: GitHubDeployState,
): GitHubDeployState {
  const providerSummary = status.providers?.github;
  if (providerSummary) {
    const connected = providerSummary.connected;
    return {
      connected,
      accountLabel: providerSummary.accountLabel ?? providerSummary.login ?? null,
      busy: false,
      error: null,
      lastPush: connected ? prev.lastPush : null,
    };
  }
  const connection = status.connections.find((item) => item.provider === "github");
  const connected = Boolean(connection);
  return {
    connected,
    accountLabel: connection?.accountLabel ?? null,
    busy: false,
    error: null,
    lastPush: connected ? prev.lastPush : null,
  };
}

function createGitHubActions(
  api: PlatformApiClient,
  kernel: StoreKernel,
  refreshCloud: () => Promise<void>,
) {
  const connectGitHub = async (token: string): Promise<void> => {
    const trimmed = token.trim();
    if (!trimmed) {
      const cur = kernel.getState().cloud;
      kernel.setState({
        cloud: {
          ...cur,
          github: { ...cur.github, error: "Enter a GitHub personal access token." },
        },
      });
      return;
    }
    if (!api.connectGitHub) return;
    const cur = kernel.getState().cloud;
    kernel.setState({
      cloud: { ...cur, github: { ...cur.github, busy: true, error: null } },
      urgentAlert: null,
    });
    try {
      const connection = await api.connectGitHub(trimmed);
      const after = kernel.getState().cloud;
      kernel.setState({
        cloud: {
          ...after,
          github: {
            ...after.github,
            connected: true,
            accountLabel: connection.accountLabel,
            busy: false,
            error: null,
          },
        },
        announcement: `Connected GitHub account (${connection.accountLabel}).`,
      });
      await refreshCloud();
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to connect GitHub.";
      const after = kernel.getState().cloud;
      kernel.setState({
        cloud: { ...after, github: { ...after.github, busy: false, error: message } },
        urgentAlert: message,
      });
    }
  };

  const disconnectGitHub = async (): Promise<void> => {
    if (!api.disconnectGitHub) return;
    const cur = kernel.getState().cloud;
    kernel.setState({
      cloud: { ...cur, github: { ...cur.github, busy: true, error: null } },
    });
    try {
      await api.disconnectGitHub();
      const after = kernel.getState().cloud;
      kernel.setState({
        cloud: {
          ...after,
          github: {
            connected: false,
            accountLabel: null,
            busy: false,
            error: null,
            lastPush: null,
          },
        },
        announcement: "Disconnected GitHub account.",
      });
      await refreshCloud();
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to disconnect GitHub.";
      const after = kernel.getState().cloud;
      kernel.setState({
        cloud: { ...after, github: { ...after.github, busy: false, error: message } },
      });
    }
  };

  const pushToGitHub = async (input: {
    readonly repoName: string;
    readonly isPrivate?: boolean;
    readonly description?: string;
    readonly commitMessage?: string;
  }): Promise<void> => {
    if (!api.pushToGitHub) return;
    const repoName = input.repoName.trim();
    if (!repoName) {
      const cur = kernel.getState().cloud;
      kernel.setState({
        cloud: { ...cur, github: { ...cur.github, error: "Enter a repository name." } },
      });
      return;
    }
    const snap = kernel.getState();
    const workspaceId = snap.activeWorkspace?.id ?? "sandbox";
    kernel.setState({
      cloud: { ...snap.cloud, github: { ...snap.cloud.github, busy: true, error: null } },
      urgentAlert: null,
    });
    try {
      const controller = kernel.getStudioController();
      const files = withoutEnvValues(controller ? (await controller.exportSnapshot()).files : kernel.getState().files);
      const result = await api.pushToGitHub({
        workspaceId,
        repoName,
        ...(input.isPrivate !== undefined ? { isPrivate: input.isPrivate } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.commitMessage !== undefined ? { commitMessage: input.commitMessage } : {}),
        files,
      });
      const current = kernel.getState();
      kernel.setState({
        cloud: {
          ...current.cloud,
          github: {
            ...current.cloud.github,
            connected: true,
            busy: false,
            error: null,
            lastPush: result,
          },
        },
        announcement: `Pushed ${String(result.filesPushed)} files to ${result.repoFullName}.`,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "GitHub push failed.";
      const current = kernel.getState();
      kernel.setState({
        cloud: { ...current.cloud, github: { ...current.cloud.github, busy: false, error: message } },
        urgentAlert: message,
      });
    }
  };

  return { connectGitHub, disconnectGitHub, pushToGitHub };
}

function createCloudActions(api: PlatformApiClient, kernel: StoreKernel) {
  const refreshCloud = async (): Promise<void> => {
    if (!kernel.getState().auth.authenticated) return;
    kernel.setState({ cloud: { ...kernel.getState().cloud, busy: true } });
    try {
      const [status, projects, vibecloudStatus] = await Promise.all([
        api.getCloudStatus(),
        api.listSupabaseProjects().catch(() => [] as readonly DatabaseSummary[]),
        api.getVibeCloudStatus
          ? api.getVibeCloudStatus().catch(() => null)
          : Promise.resolve(null),
      ]);
      const cur = kernel.getState().cloud;
      kernel.setState({
        cloud: {
          ...cur,
          connections: status.connections,
          demoMode: status.demoMode,
          github: deriveGitHubDeployState(status, cur.github),
          supabaseProjects: projects,
          vibecloud: vibecloudStatus
            ? {
                ...cur.vibecloud,
                status: vibecloudStatus.probe,
                connection: vibecloudStatus.connection,
                busy: false,
              }
            : cur.vibecloud,
          busy: false,
        },
      });
    } catch {
      kernel.setState({ cloud: { ...kernel.getState().cloud, busy: false } });
    }
  };

  const connectSupabase = async (token: string): Promise<void> => {
    kernel.setState({ cloud: { ...kernel.getState().cloud, busy: true }, urgentAlert: null });
    try {
      await api.connectSupabase(token);
      await refreshCloud();
      kernel.setState({ announcement: "Connected Supabase account." });
    } catch (err) {
      kernel.setState({
        cloud: { ...kernel.getState().cloud, busy: false },
        urgentAlert: err instanceof Error ? err.message : "Failed to connect Supabase.",
      });
    }
  };

  const disconnectSupabase = async (): Promise<void> => {
    kernel.setState({ cloud: { ...kernel.getState().cloud, busy: true } });
    try {
      await api.disconnectSupabase();
      await refreshCloud();
    } catch {
      kernel.setState({ cloud: { ...kernel.getState().cloud, busy: false } });
    }
  };

  const provisionSupabase = async (name: string, region: string): Promise<void> => {
    kernel.setState({ cloud: { ...kernel.getState().cloud, busy: true }, urgentAlert: null });
    try {
      const binding = await api.provisionSupabaseProject({ name, region });
      await kernel.applyEnvToWorkspace(binding.publicEnv);
      kernel.setState({
        cloud: { ...kernel.getState().cloud, activeDbBinding: binding, busy: false },
      });
      await refreshCloud();
    } catch (err) {
      kernel.setState({
        cloud: { ...kernel.getState().cloud, busy: false },
        urgentAlert: err instanceof Error ? err.message : "Provisioning failed.",
      });
    }
  };

  const bindSupabase = async (projectId: string): Promise<void> => {
    const workspaceId = kernel.getState().activeWorkspace?.id ?? "default";
    kernel.setState({ cloud: { ...kernel.getState().cloud, busy: true }, urgentAlert: null });
    try {
      const binding = await api.bindSupabaseProject(projectId, workspaceId);
      await kernel.applyEnvToWorkspace(binding.publicEnv);
      kernel.setState({
        cloud: { ...kernel.getState().cloud, activeDbBinding: binding, busy: false },
      });
    } catch (err) {
      kernel.setState({
        cloud: { ...kernel.getState().cloud, busy: false },
        urgentAlert: err instanceof Error ? err.message : "Supabase bind failed.",
      });
    }
  };

  const applyMigrations = async (migrations: readonly SqlMigrationInput[]): Promise<void> => {
    const projectId = kernel.getState().cloud.activeDbBinding?.projectId;
    if (!projectId) return;
    kernel.setState({ cloud: { ...kernel.getState().cloud, busy: true }, urgentAlert: null });
    try {
      const result = await api.applySupabaseMigrations(projectId, migrations);
      kernel.setState({
        cloud: { ...kernel.getState().cloud, migrationResult: result, busy: false },
        announcement: result.error
          ? `Migration error: ${result.error}`
          : `Applied ${result.applied.length} SQL migrations.`,
      });
    } catch (err) {
      kernel.setState({
        cloud: { ...kernel.getState().cloud, busy: false },
        urgentAlert: err instanceof Error ? err.message : "Migration failed.",
      });
    }
  };

  const connectVercel = async (token: string): Promise<void> => {
    kernel.setState({ cloud: { ...kernel.getState().cloud, busy: true }, urgentAlert: null });
    try {
      await api.connectVercel(token);
      await refreshCloud();
      kernel.setState({ announcement: "Connected Vercel account." });
    } catch (err) {
      kernel.setState({
        cloud: { ...kernel.getState().cloud, busy: false },
        urgentAlert: err instanceof Error ? err.message : "Failed to connect Vercel.",
      });
    }
  };

  const disconnectVercel = async (): Promise<void> => {
    kernel.setState({ cloud: { ...kernel.getState().cloud, busy: true } });
    try {
      await api.disconnectVercel();
      await refreshCloud();
    } catch {
      kernel.setState({ cloud: { ...kernel.getState().cloud, busy: false } });
    }
  };

  const deployToVercel = async (projectName: string): Promise<void> => {
    const snap = kernel.getState();
    const workspaceId = snap.activeWorkspace?.id ?? "sandbox";
    kernel.setState({
      viewState: snap.route.kind === "studio" ? "CLOUD_DEPLOYING" : snap.viewState,
      cloud: {
        ...snap.cloud,
        busy: true,
        deployStatus: "queued",
        deployLogs: ["Creating deployment snapshot from Vivari workspace..."],
        deployError: null,
        liveUrl: null,
      },
    });
    try {
      const controller = kernel.getStudioController();
      const files = withoutEnvValues(controller ? (await controller.exportSnapshot()).files : kernel.getState().files);
      const env = {
        ...kernel.getState().envVars,
        ...(kernel.getState().cloud.activeDbBinding?.publicEnv ?? {}),
      };
      const { deployId } = await api.deployVercel({ workspaceId, projectName, files, env });
      kernel.setState({ cloud: { ...kernel.getState().cloud, deployId } });

      for await (const event of api.streamVercelDeployment(deployId)) {
        const current = kernel.getState();
        const logs = event.logLine
          ? [...current.cloud.deployLogs, event.logLine]
          : current.cloud.deployLogs;
        kernel.setState({
          cloud: {
            ...current.cloud,
            deployStatus: event.status,
            liveUrl: event.liveUrl ?? current.cloud.liveUrl,
            deployError: event.errorMessage ?? current.cloud.deployError,
            deployLogs: logs,
            busy: event.status === "queued" || event.status === "building",
          },
          viewState:
            event.status === "ready" && current.route.kind === "studio"
              ? "STUDIO_DEPLOYED"
              : current.viewState,
        });
      }
      const after = kernel.getState();
      kernel.setState({
        cloud: { ...after.cloud, busy: false },
        announcement: after.cloud.liveUrl
          ? `Deployment live at ${after.cloud.liveUrl}`
          : "Deployment completed.",
      });
    } catch (err) {
      kernel.setState({
        cloud: {
          ...kernel.getState().cloud,
          busy: false,
          deployStatus: "error",
          deployError: err instanceof Error ? err.message : "Deployment failed.",
        },
        viewState: kernel.getState().route.kind === "studio" ? "STUDIO_READY" : kernel.getState().viewState,
      });
    }
  };

  const vibeCloudActions = createVibeCloudActions(api, kernel, refreshCloud);
  const vibeCloudBackendActions = createVibeCloudBackendActions(api, kernel);
  const githubActions = createGitHubActions(api, kernel, refreshCloud);

  return {
    refreshCloud,
    connectSupabase,
    disconnectSupabase,
    provisionSupabase,
    bindSupabase,
    applyMigrations,
    connectVercel,
    disconnectVercel,
    deployToVercel,
    ...githubActions,
    ...vibeCloudActions,
    ...vibeCloudBackendActions,
  };
}

function createByokActions(api: PlatformApiClient, kernel: StoreKernel) {
  const refreshByok = async (): Promise<void> => {
    const [healthResult, byokResult] = await Promise.allSettled([
      api.getHealth(),
      kernel.getState().auth.authenticated ? api.getByokStatus() : Promise.resolve(null),
    ]);
    const health = healthResult.status === "fulfilled" ? healthResult.value : kernel.getState().health;
    const byokData = byokResult.status === "fulfilled" ? byokResult.value : null;
    const curByok = kernel.getState().byok;
    kernel.setState({
      health,
      byok: byokData
        ? {
            ...curByok,
            providers: byokData.providers,
            byokAllowed: byokData.byokAllowed,
            busy: false,
          }
        : { ...curByok, busy: false },
    });
  };

  const saveByokKey = async (provider: ByokProvider, apiKey: string, label?: string): Promise<void> => {
    kernel.setState({ byok: { ...kernel.getState().byok, busy: true }, urgentAlert: null });
    try {
      const updated = await api.saveByokKey(provider, apiKey, label);
      kernel.setState({
        byok: {
          ...kernel.getState().byok,
          providers: updated.providers,
          byokAllowed: updated.byokAllowed,
          preferredProvider: provider,
          busy: false,
        },
        announcement: `Encrypted ${provider} key saved.`,
      });
    } catch (err) {
      kernel.setState({
        byok: { ...kernel.getState().byok, busy: false },
        urgentAlert: err instanceof Error ? err.message : "Failed to save provider key.",
      });
    }
  };

  const deleteByokKey = async (provider: ByokProvider): Promise<void> => {
    kernel.setState({ byok: { ...kernel.getState().byok, busy: true }, urgentAlert: null });
    try {
      const updated = await api.deleteByokKey(provider);
      const curPreferred = kernel.getState().byok.preferredProvider;
      kernel.setState({
        byok: {
          ...kernel.getState().byok,
          providers: updated.providers,
          byokAllowed: updated.byokAllowed,
          preferredProvider: curPreferred === provider ? null : curPreferred,
          busy: false,
        },
        announcement: `Removed ${provider} provider key.`,
      });
    } catch (err) {
      kernel.setState({
        byok: { ...kernel.getState().byok, busy: false },
        urgentAlert: err instanceof Error ? err.message : "Failed to remove provider key.",
      });
    }
  };

  const setPreferredByokProvider = (provider: ByokProvider | null) => {
    kernel.setState({
      byok: { ...kernel.getState().byok, preferredProvider: provider },
    });
  };

  return { refreshByok, saveByokKey, deleteByokKey, setPreferredByokProvider };
}

export function createCloudAndBillingActions(api: PlatformApiClient, kernel: StoreKernel) {
  return {
    ...createBillingActions(api, kernel),
    ...createCloudActions(api, kernel),
    ...createByokActions(api, kernel),
  };
}
