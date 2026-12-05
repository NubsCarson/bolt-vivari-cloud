import {
  sendEmulatorJson,
  startLoopbackEmulator,
  type RunningLoopbackEmulator,
} from "./http-helper.ts";

export interface EmulatedVercelDeployment {
  readonly id: string;
  readonly projectId: string;
  readonly name: string;
  readonly url: string;
  readonly framework: string | null;
  readonly env: Readonly<Record<string, string>>;
  readonly fileCount: number;
  pollCount: number;
  readonly failOnBuild: boolean;
}

export interface VercelEmulatorState {
  readonly validTokens: Set<string>;
  readonly deployments: Map<string, EmulatedVercelDeployment>;
}

export interface VercelEmulatorOptions {
  readonly validToken?: string;
}

function isAuthorized(headers: Readonly<Record<string, string>>, validTokens: Set<string>): boolean {
  const auth = headers.authorization ?? "";
  if (!auth.startsWith("Bearer ")) {
    return false;
  }
  return validTokens.has(auth.slice(7).trim());
}

function readyStateForPoll(deployment: EmulatedVercelDeployment): string {
  if (deployment.pollCount <= 1) {
    return "QUEUED";
  }
  if (deployment.pollCount === 2) {
    return "BUILDING";
  }
  return deployment.failOnBuild ? "ERROR" : "READY";
}

export async function startVercelEmulator(
  options: VercelEmulatorOptions = {},
): Promise<RunningLoopbackEmulator<VercelEmulatorState>> {
  const token = options.validToken ?? "vrc_emulator_test_token";

  return startLoopbackEmulator<VercelEmulatorState>({
    createInitialState: () => ({
      validTokens: new Set([token]),
      deployments: new Map<string, EmulatedVercelDeployment>(),
    }),
    handleRequest: (ctx, res) => {
      if (!isAuthorized(ctx.headers, ctx.state.validTokens)) {
        sendEmulatorJson(res, 401, { error: { message: "Invalid Vercel token" } });
        return;
      }

      if (ctx.method === "GET" && ctx.pathname === "/v2/user") {
        sendEmulatorJson(res, 200, {
          user: {
            id: "usr_vercel_emu_01",
            username: "maya-studio",
            email: "maya@studio.example",
            name: "Maya Lin",
            defaultTeamId: "team_emu_01",
          },
        });
        return;
      }

      if (ctx.method === "POST" && ctx.pathname === "/v13/deployments") {
        const rec = (ctx.body ?? {}) as Record<string, unknown>;
        const name = typeof rec.name === "string" && rec.name.trim() ? rec.name.trim() : "app";
        const files = Array.isArray(rec.files) ? rec.files : [];
        const settings = (rec.projectSettings ?? {}) as Record<string, unknown>;
        const env = (rec.env ?? {}) as Record<string, string>;
        const id = `dpl_emu_${String(ctx.state.deployments.size + 1).padStart(4, "0")}`;
        const projectId = `prj_emu_${name}`;
        const deployment: EmulatedVercelDeployment = {
          id,
          projectId,
          name,
          url: `${name}-${id}.emulator.vercel.local`,
          framework: typeof settings.framework === "string" ? settings.framework : null,
          env,
          fileCount: files.length,
          pollCount: 0,
          failOnBuild: name.includes("fail-build"),
        };
        ctx.state.deployments.set(id, deployment);
        sendEmulatorJson(res, 200, {
          id: deployment.id,
          projectId: deployment.projectId,
          name: deployment.name,
          url: deployment.url,
          readyState: "QUEUED",
        });
        return;
      }

      const detailMatch = /^\/v13\/deployments\/([^/]+)$/.exec(ctx.pathname);
      if (ctx.method === "GET" && detailMatch) {
        const deployId = decodeURIComponent(detailMatch[1] ?? "");
        const deployment = ctx.state.deployments.get(deployId);
        if (!deployment) {
          sendEmulatorJson(res, 404, { error: { message: "Deployment not found" } });
          return;
        }
        deployment.pollCount += 1;
        const readyState = readyStateForPoll(deployment);
        sendEmulatorJson(res, 200, {
          id: deployment.id,
          projectId: deployment.projectId,
          name: deployment.name,
          url: deployment.url,
          readyState,
          ...(readyState === "ERROR"
            ? { errorCode: "BUILD_FAILED", errorMessage: "Simulated emulator build error" }
            : {}),
        });
        return;
      }

      const eventsMatch = /^\/v3\/deployments\/([^/]+)\/events$/.exec(ctx.pathname);
      if (ctx.method === "GET" && eventsMatch) {
        const deployId = decodeURIComponent(eventsMatch[1] ?? "");
        const deployment = ctx.state.deployments.get(deployId);
        if (!deployment) {
          sendEmulatorJson(res, 404, { error: { message: "Deployment not found" } });
          return;
        }
        const events: Array<{ readonly id: string; readonly created: number; readonly text: string }> = [
          {
            id: `${deployId}-evt-1`,
            created: 1,
            text: `Queued ${String(deployment.fileCount)} files for ${deployment.name}`,
          },
        ];
        if (deployment.pollCount >= 2) {
          events.push({
            id: `${deployId}-evt-2`,
            created: 2,
            text: `Building ${deployment.framework ?? "static"} project with ${String(Object.keys(deployment.env).length)} env vars`,
          });
        }
        if (deployment.pollCount >= 3 && !deployment.failOnBuild) {
          events.push({
            id: `${deployId}-evt-3`,
            created: 3,
            text: `Build completed -> https://${deployment.url}`,
          });
        }
        sendEmulatorJson(res, 200, events);
      }
    },
  });
}
