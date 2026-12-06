import { createBillingService } from "@repo/billing";
import { createVibeCloudBridgeAdapter, type FetchLike } from "@repo/cloud-integrations";
import type {
  CloudConnectionSummary,
  VibeCloudBackendOverview,
  VibeCloudBackendProvisionResult,
  VibeCloudDeployResult,
  WorkspaceDeploymentRecord,
} from "@repo/contracts";
import { createDbRepositories, createFieldCipher, createNodeSqliteDbStore } from "@repo/db";
import { describe, expect, test } from "vitest";
import type { AuthenticatedSession } from "../src/middleware/index.ts";
import { createCloudRoutes } from "../src/routes/cloud.ts";
import { confirmTestPlan } from "./fixtures/settled-plan.ts";

describe("VibeCloud cloud routes (/api/cloud/vibecloud/*)", () => {
  test("probes status, encrypts optional connection token, deploys to live VibeCloud, and disconnects cleanly", async () => {
    const db = createNodeSqliteDbStore(":memory:");
    const repos = createDbRepositories(db);
    const cipher = createFieldCipher("test-vibecel-master-key-2026-abcdef");
    const user = repos.users.upsertDemoUser({
      id: "usr_vc_1",
      email: "maya@vibecel.example",
      name: "Maya Lin",
      avatarUrl: null,
    });
    const session: AuthenticatedSession = {
      sessionId: "sess_test_vc",
      user,
      scopes: [],
      hasContextScopes: false,
    };
    const workspace = repos.workspaces.create({
      userId: user.id,
      title: "Friday Retainer Cockpit",
      mode: "studio",
    });

    const mockFetch: FetchLike = (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/health")) {
        return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
      }
      if (url.endsWith("/v8/artifacts/status")) {
        return Promise.resolve(
          new Response(JSON.stringify({ status: "enabled", quotaGb: 20 }), { status: 200 }),
        );
      }
      if (url.endsWith("/api/projects")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              project: {
                id: "prj_vc_live_1",
                slug: "friday-retainer-cockpit",
                name: "Friday Retainer Cockpit",
              },
            }),
            { status: 201 },
          ),
        );
      }
      if (url.includes("/secrets")) {
        return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
      }
      if (url.endsWith("/hosting/preview")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              deployment: {
                id: "dep_vc_live_1",
                liveUrl: "https://preview-v1.friday-retainer-cockpit.preview.vibecloud.example",
                status: "live",
              },
            }),
            { status: 201 },
          ),
        );
      }
      return Promise.resolve(new Response("Not Found", { status: 404 }));
    };

    const routes = createCloudRoutes({
      db,
      repos,
      cipher,
      managedProvisioningEnabled: true,
      vibeCloudAdapter: createVibeCloudBridgeAdapter({
        baseUrl: "http://127.0.0.1:4326",
        appUrl: "http://127.0.0.1:5174",
        fetchImpl: mockFetch,
      }),
    });

    try {
      const statusRes = await routes.handle(
        new Request(
          `http://localhost:4325/api/cloud/vibecloud/status?workspaceId=${encodeURIComponent(workspace.id)}`,
        ),
        session,
      );
      expect(statusRes?.status).toBe(200);
      const statusJson = (await statusRes!.json()) as {
        readonly reachable: boolean;
        readonly mode: string;
        readonly cacheEnabled: boolean;
        readonly cacheQuotaGb: number;
      };
      expect(statusJson.reachable).toBe(true);
      expect(statusJson.mode).toBe("live");
      expect(statusJson.cacheEnabled).toBe(true);
      expect(statusJson.cacheQuotaGb).toBe(20);

      const secretToken = "vc_live_tok_never_store_plaintext_999";
      const connectRes = await routes.handle(
        new Request("http://localhost:4325/api/cloud/vibecloud/connect", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            apiUrl: "http://127.0.0.1:4326",
            token: secretToken,
            label: "Tidewater Local",
          }),
        }),
        session,
      );
      expect(connectRes?.status).toBe(200);
      const connectJson = (await connectRes!.json()) as {
        readonly connection: CloudConnectionSummary;
        readonly hasToken: boolean;
      };
      expect(connectJson.hasToken).toBe(true);
      expect(connectJson.connection.provider).toBe("vibecloud");
      expect(JSON.stringify(connectJson)).not.toContain(secretToken);

      const storedRow = repos.cloudConnections.getByUserAndProvider(user.id, "vibecloud");
      expect(storedRow?.credentialsEnc).toBeDefined();
      expect(storedRow?.credentialsEnc).not.toContain(secretToken);

      const deployRes = await routes.handle(
        new Request("http://localhost:4325/api/cloud/vibecloud/deploy", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            workspaceId: workspace.id,
            projectName: "Friday Retainer Cockpit",
            includeSupabaseEnv: true,
          }),
        }),
        session,
      );
      expect(deployRes?.status).toBe(201);
      const deployJson = (await deployRes!.json()) as {
        readonly deployment: WorkspaceDeploymentRecord;
        readonly result: VibeCloudDeployResult;
      };
      expect(deployJson.deployment.provider).toBe("vibecloud");
      expect(deployJson.deployment.status).toBe("ready");
      expect(deployJson.result.mode).toBe("live");
      expect(deployJson.result.cacheStatus).toBe("r2_v8_ready");
      expect(deployJson.result.estimatedMonthlyUsd.total).toBe("$0.12");

      const deleteRes = await routes.handle(
        new Request("http://localhost:4325/api/cloud/vibecloud", { method: "DELETE" }),
        session,
      );
      expect(deleteRes?.status).toBe(200);
      const deleteJson = (await deleteRes!.json()) as { readonly disconnected: boolean };
      expect(deleteJson.disconnected).toBe(true);
    } finally {
      db.close();
    }
  });
});

describe("VibeCloud 4-Pack Managed Backend API routes", () => {
  test("provisions backend, encrypts appKey at rest, serves overview, and auto-injects env on deploy", async () => {
    const db = createNodeSqliteDbStore(":memory:");
    const repos = createDbRepositories(db);
    const cipher = createFieldCipher("test-vibecel-master-key-2026-abcdef");
    const user = repos.users.upsertDemoUser({
      id: "usr_vc_backend_1",
      email: "maya@vibecel.example",
      name: "Maya Lin",
      avatarUrl: null,
    });
    const session: AuthenticatedSession = {
      sessionId: "sess_vc_backend_1",
      user,
      scopes: [],
      hasContextScopes: false,
    };
    const workspace = repos.workspaces.create({
      userId: user.id,
      title: "Retainer Billing Portal",
      mode: "studio",
    });

    const appKeyValue = "vc_app_99887766554433221100aabbccddeeff9988776655443322";
    const pushedSecrets: string[] = [];
    let projectCreateCount = 0;

    const mockFetch: FetchLike = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/health")) {
        return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
      }
      if (url.endsWith("/v8/artifacts/status")) {
        return Promise.resolve(
          new Response(JSON.stringify({ status: "enabled", quotaGb: 20 }), { status: 200 }),
        );
      }
      if (url.endsWith("/api/auth/demo")) {
        return Promise.resolve(
          new Response(JSON.stringify({ authenticated: true }), {
            status: 200,
            headers: { "set-cookie": "vc_session=vc_backend_cookie; HttpOnly; Path=/" },
          }),
        );
      }
      if (url.endsWith("/api/projects")) {
        projectCreateCount += 1;
        return Promise.resolve(
          new Response(
            JSON.stringify({
              project: {
                id: "prj_vc_managed_7",
                slug: "retainer-billing-portal",
                name: "Retainer Billing Portal",
              },
            }),
            { status: 201 },
          ),
        );
      }
      if (url.endsWith("/api/projects/prj_vc_managed_7/backend/provision")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              projectId: "prj_vc_managed_7",
              appKey: appKeyValue,
              dbUrl: "http://127.0.0.1:4326/v1/apps/prj_vc_managed_7/db",
              authUrl: "http://127.0.0.1:4326/v1/apps/prj_vc_managed_7/auth",
              storageUrl: "http://127.0.0.1:4326/v1/apps/prj_vc_managed_7/storage",
              aiBaseUrl: "http://127.0.0.1:4326/v1/apps/prj_vc_managed_7/ai",
              billingUrl: "http://127.0.0.1:4326/v1/apps/prj_vc_managed_7/billing",
              provisionedAt: 1_770_000_100_000,
            }),
            { status: 201 },
          ),
        );
      }
      if (url.endsWith("/api/projects/prj_vc_managed_7/backend/overview")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              projectId: "prj_vc_managed_7",
              provisioned: true,
              keyHint: "vc_app_998...3322",
              tables: [
                { table: "clients", rowCount: 6, updatedAt: 1_770_000_100_200 },
                { table: "invoices", rowCount: 18, updatedAt: 1_770_000_100_300 },
              ],
              totalRows: 24,
              userCount: 4,
              storageObjectCount: 3,
              storageTotalBytes: 8192,
              aiUsage: {
                requestCount: 9,
                ownKeyRequests: 0,
                promptTokens: 3200,
                completionTokens: 1600,
                providerCents: 250,
                markupCents: 50,
                totalCents: 300,
              },
              billing: {
                plans: [{ slug: "starter", name: "Starter", amountCents: 1900, interval: "month" }],
                checkoutCount: 2,
                activeEntitlements: 2,
                revenueCents: 3800,
              },
            }),
            { status: 200 },
          ),
        );
      }
      if (url.endsWith("/api/projects/prj_vc_managed_7/secrets")) {
        if (typeof init?.body === "string") {
          const parsedBody = JSON.parse(init.body) as { readonly name?: string };
          if (parsedBody.name) {
            pushedSecrets.push(parsedBody.name);
          }
        }
        return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
      }
      if (url.endsWith("/api/projects/prj_vc_managed_7/hosting/preview")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              deployment: {
                id: "dep_vc_managed_7",
                liveUrl: "https://preview-v1.retainer-billing-portal.preview.vibecloud.example",
                status: "live",
              },
            }),
            { status: 201 },
          ),
        );
      }
      return Promise.resolve(new Response("Not Found", { status: 404 }));
    };

    const routes = createCloudRoutes({
      db,
      repos,
      cipher,
      managedProvisioningEnabled: true,
      vibeCloudAdapter: createVibeCloudBridgeAdapter({
        baseUrl: "http://127.0.0.1:4326",
        appUrl: "http://127.0.0.1:5174",
        fetchImpl: mockFetch,
      }),
    });

    try {
      const provisionRes = await routes.handle(
        new Request("http://localhost:4325/api/cloud/vibecloud/backend/provision", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            workspaceId: workspace.id,
            projectName: "Retainer Billing Portal",
            capabilities: ["db_auth", "storage", "ai_gateway", "billing"],
          }),
        }),
        session,
      );
      expect(provisionRes?.status).toBe(201);
      const provisioned = (await provisionRes!.json()) as VibeCloudBackendProvisionResult;
      expect(provisioned.mode).toBe("live");
      expect(provisioned.projectId).toBe("prj_vc_managed_7");
      expect(provisioned.appKey).toBe(appKeyValue);
      expect(provisioned.envVars.VIBECLOUD_DB_URL).toContain("/v1/apps/prj_vc_managed_7/db");
      expect(provisioned.envVars.VIBECLOUD_AI_BASE_URL).toContain("/v1/apps/prj_vc_managed_7/ai");
      expect(provisioned.envVars.VIBECLOUD_BILLING_URL).toContain("/v1/apps/prj_vc_managed_7/billing");
      expect(provisioned.overview.tables).toHaveLength(2);
      expect(provisioned.overview.aiUsage.totalCents).toBe(300);

      const storedConn = repos.cloudConnections.getByUserAndProvider(user.id, "vibecloud");
      expect(storedConn?.credentialsEnc).toBeDefined();
      expect(storedConn?.credentialsEnc).not.toContain(appKeyValue);
      expect(JSON.stringify(storedConn?.metadata)).not.toContain(appKeyValue);

      const statusRes = await routes.handle(
        new Request(
          `http://localhost:4325/api/cloud/vibecloud/status?workspaceId=${encodeURIComponent(workspace.id)}`,
        ),
        session,
      );
      expect(statusRes?.status).toBe(200);
      const statusText = await statusRes!.text();
      expect(statusText).not.toContain(appKeyValue);
      expect(statusText).toContain("prj_vc_managed_7");

      const overviewRes = await routes.handle(
        new Request(
          `http://localhost:4325/api/cloud/vibecloud/backend/overview?workspaceId=${encodeURIComponent(workspace.id)}`,
        ),
        session,
      );
      expect(overviewRes?.status).toBe(200);
      const overviewJson = (await overviewRes!.json()) as {
        readonly provisioned: boolean;
        readonly overview: VibeCloudBackendOverview;
      };
      expect(overviewJson.provisioned).toBe(true);
      expect(overviewJson.overview.userCount).toBe(4);
      expect(overviewJson.overview.aiUsage.markupCents).toBe(50);
      expect(overviewJson.overview.billing.revenueCents).toBe(3800);
      expect(JSON.stringify(overviewJson)).not.toContain(appKeyValue);

      const deployRes = await routes.handle(
        new Request("http://localhost:4325/api/cloud/vibecloud/deploy", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            workspaceId: workspace.id,
            projectName: "Retainer Billing Portal",
            provisionBackend: true,
          }),
        }),
        session,
      );
      expect(deployRes?.status).toBe(201);
      const deployJson = (await deployRes!.json()) as {
        readonly deployment: WorkspaceDeploymentRecord;
        readonly result: VibeCloudDeployResult;
        readonly backend: VibeCloudBackendProvisionResult | null;
      };
      expect(projectCreateCount).toBe(1);
      expect(deployJson.result.projectId).toBe("prj_vc_managed_7");
      expect(deployJson.backend?.projectId).toBe("prj_vc_managed_7");
      expect(deployJson.deployment.envKeys).toContain("VIBECLOUD_DB_URL");
      expect(deployJson.deployment.envKeys).toContain("VIBECLOUD_AUTH_URL");
      expect(deployJson.deployment.envKeys).toContain("VIBECLOUD_STORAGE_URL");
      expect(deployJson.deployment.envKeys).toContain("VIBECLOUD_AI_BASE_URL");
      expect(deployJson.deployment.envKeys).toContain("VIBECLOUD_BILLING_URL");
      expect(pushedSecrets).toContain("VIBECLOUD_APP_KEY");
    } finally {
      db.close();
    }
  });

  test("never fabricates .preview.vibecloud.example URLs or vc_prj_* backends for real Google users when VibeCloud is offline", async () => {
    const db = createNodeSqliteDbStore(":memory:");
    const repos = createDbRepositories(db);
    const cipher = createFieldCipher("test-vibecel-master-key-2026-abcdef");
    const realUser = repos.users.upsertGoogleUser({
      googleSub: "sub_real_builder_1",
      email: "builder@realcompany.dev",
      name: "Real Builder",
      avatarUrl: null,
    });
    expect(realUser.isDemo).toBe(false);

    const session: AuthenticatedSession = {
      sessionId: "sess_real_builder_1",
      user: realUser,
      scopes: ["openid", "email", "profile"],
      hasContextScopes: false,
    };
    const workspace = repos.workspaces.create({
      userId: realUser.id,
      title: "Production CRM",
      mode: "studio",
    });

    const billing = createBillingService(db);
    await confirmTestPlan(billing, realUser.id);
    const routes = createCloudRoutes({
      db,
      repos,
      cipher,
      managedProvisioningEnabled: true,
      getCreditSummary: (userId, options) => billing.getCreditSummary(userId, options),
      vibeCloudAdapter: createVibeCloudBridgeAdapter({
        baseUrl: "http://127.0.0.1:4396",
        fetchImpl: () => Promise.reject(new Error("connect ECONNREFUSED")),
      }),
    });

    try {
      const cloudStatusRes = await routes.handle(
        new Request("http://localhost:4325/api/cloud/status"),
        session,
      );
      expect(cloudStatusRes?.status).toBe(200);
      const cloudStatusJson = (await cloudStatusRes!.json()) as {
        readonly providers: {
          readonly vibecloud: {
            readonly connected: boolean;
            readonly mode: string;
            readonly accountLabel: string | null;
          };
        };
      };
      expect(cloudStatusJson.providers.vibecloud.connected).toBe(false);
      expect(cloudStatusJson.providers.vibecloud.mode).toBe("disconnected");
      expect(cloudStatusJson.providers.vibecloud.accountLabel).toBeNull();

      const statusRes = await routes.handle(
        new Request(
          `http://localhost:4325/api/cloud/vibecloud/status?workspaceId=${encodeURIComponent(workspace.id)}`,
        ),
        session,
      );
      expect(statusRes?.status).toBe(200);
      const statusJson = (await statusRes!.json()) as {
        readonly reachable: boolean;
        readonly connected: boolean;
        readonly accountLabel: string;
      };
      expect(statusJson.reachable).toBe(false);
      expect(statusJson.connected).toBe(false);
      expect(statusJson.accountLabel).toBe("Not configured");

      const connectRes = await routes.handle(
        new Request("http://localhost:4325/api/cloud/vibecloud/connect", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ apiUrl: "http://127.0.0.1:4396" }),
        }),
        session,
      );
      expect(connectRes?.status).toBe(503);
      const connectJson = (await connectRes!.json()) as { readonly code: string };
      expect(connectJson.code).toBe("VIBECLOUD_UNAVAILABLE");

      const deployRes = await routes.handle(
        new Request("http://localhost:4325/api/cloud/vibecloud/deploy", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            workspaceId: workspace.id,
            projectName: "Production CRM",
          }),
        }),
        session,
      );
      expect(deployRes?.status).toBe(503);
      const deployBody = await deployRes!.text();
      expect(deployBody).toContain("VIBECLOUD_UNAVAILABLE");
      expect(deployBody).not.toContain("preview.vibecloud.example");
      expect(repos.deployments.listByWorkspaceId(workspace.id, realUser.id)).toHaveLength(0);

      const provisionRes = await routes.handle(
        new Request("http://localhost:4325/api/cloud/vibecloud/backend/provision", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            workspaceId: workspace.id,
            projectName: "Production CRM",
          }),
        }),
        session,
      );
      expect(provisionRes?.status).toBe(503);
      const provisionBody = await provisionRes!.text();
      expect(provisionBody).toContain("VIBECLOUD_UNAVAILABLE");
      expect(provisionBody).not.toContain("vc_prj_");
    } finally {
      db.close();
    }
  });
});
