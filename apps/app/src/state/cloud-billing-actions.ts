import type {
  ByokProvider,
  DatabaseSummary,
  SqlMigrationInput,
  SubscriptionTier,
  TopUpPackId,
} from "@repo/contracts";
import type { PlatformApiClient } from "../api/client.ts";
import type { StoreKernel } from "./types.ts";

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
    kernel.setState({ busyBilling: true, urgentAlert: null });
    try {
      const returnUrl =
        typeof window !== "undefined" ? `${window.location.origin}/billing/return` : "/billing/return";
      const result = await api.createCheckout({ kind: "subscription", tier, returnUrl });
      if (result.mode === "stripe_redirect" && result.url) {
        window.location.assign(result.url);
        return;
      }
      await refreshBilling();
      kernel.setState({
        busyBilling: false,
        quotaBlocked: null,
        announcement: `Upgraded to ${tier.toUpperCase()} plan.`,
      });
    } catch (err) {
      kernel.setState({
        busyBilling: false,
        urgentAlert: err instanceof Error ? err.message : "Checkout failed.",
      });
    }
  };

  const checkoutTopUp = async (packId: TopUpPackId): Promise<void> => {
    kernel.setState({ busyBilling: true, urgentAlert: null });
    try {
      const returnUrl =
        typeof window !== "undefined" ? `${window.location.origin}/billing/return` : "/billing/return";
      const result = await api.createCheckout({ kind: "topup", packId, returnUrl });
      if (result.mode === "stripe_redirect" && result.url) {
        window.location.assign(result.url);
        return;
      }
      await refreshBilling();
      kernel.setState({
        busyBilling: false,
        quotaBlocked: null,
        announcement: "Credit top-up added to rollover balance.",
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

  return { refreshBilling, checkoutSubscription, checkoutTopUp, openBillingPortal };
}

function createCloudActions(api: PlatformApiClient, kernel: StoreKernel) {
  const refreshCloud = async (): Promise<void> => {
    if (!kernel.getState().auth.authenticated) return;
    kernel.setState({ cloud: { ...kernel.getState().cloud, busy: true } });
    try {
      const [status, projects] = await Promise.all([
        api.getCloudStatus(),
        api.listSupabaseProjects().catch(() => [] as readonly DatabaseSummary[]),
      ]);
      kernel.setState({
        cloud: {
          ...kernel.getState().cloud,
          connections: status.connections,
          demoMode: status.demoMode,
          supabaseProjects: projects,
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
      const files = controller ? (await controller.exportSnapshot()).files : kernel.getState().files;
      const env = kernel.getState().cloud.activeDbBinding?.publicEnv ?? {};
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
