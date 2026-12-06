import {
  asRecord,
  asString,
  bearerToken,
  createEmulatorServer,
  ownGet,
  pruneRecordCap,
  sendJson,
  type EmulatorOptions,
  type RunningEmulator,
} from "vibestack/emulate";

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
  readonly deployments: Record<string, EmulatedVercelDeployment>;
  nextDeploySeq: number;
}

export interface VercelEmulatorOptions extends EmulatorOptions {
  readonly validToken?: string;
}

export type RunningVercelEmulator = RunningEmulator<VercelEmulatorState>;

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
): Promise<RunningVercelEmulator> {
  const initialToken = options.validToken ?? "vrc_emulator_test_token";

  return createEmulatorServer<VercelEmulatorState>({
    options,
    createInitial: () => ({
      validTokens: new Set<string>([initialToken]),
      deployments: Object.create(null) as Record<string, EmulatedVercelDeployment>,
      nextDeploySeq: 0,
    }),
    serializeState: (state) => ({
      validTokens: [...state.validTokens].sort(),
      deployments: state.deployments,
      nextDeploySeq: state.nextDeploySeq,
    }),
    deserializeState: (raw) => {
      const rec = asRecord(raw);
      const tokens = Array.isArray(rec?.validTokens)
        ? rec.validTokens.filter((item): item is string => typeof item === "string")
        : [initialToken];
      return {
        validTokens: new Set<string>(tokens.length > 0 ? tokens : [initialToken]),
        deployments: {
          ...((asRecord(rec?.deployments) as Record<string, EmulatedVercelDeployment> | undefined) ?? {}),
        },
        nextDeploySeq: typeof rec?.nextDeploySeq === "number" ? rec.nextDeploySeq : 0,
      };
    },
    defaultFaultBody: (fault) => ({
      error: {
        code: fault.status === 429 ? "rate_limited" : "internal_server_error",
        message: `Injected Vercel emulator fault (${String(fault.status ?? 503)})`,
      },
    }),
    onRequest: (req, res, ctx) => {
      const state = ctx.getState();
      const token = bearerToken(req.headers);
      if (!token || !state.validTokens.has(token)) {
        sendJson(res, 401, { error: { message: "Invalid Vercel token" } });
        return;
      }

      if (req.method === "GET" && req.pathname === "/v2/user") {
        sendJson(res, 200, {
          user: {
            id: "usr_vercel_emu_01",
            username: "vibecel-emu",
            email: "builder@vibecel.example",
            name: "Vibecel Builder",
            defaultTeamId: "team_emu_01",
          },
        });
        return;
      }

      if (req.method === "POST" && req.pathname === "/v13/deployments") {
        const body = asRecord(req.body);
        const name = asString(body?.name)?.trim() || "app";
        const files = Array.isArray(body?.files) ? body.files : [];
        const settings = asRecord(body?.projectSettings);
        const envRaw = asRecord(body?.env);
        const env: Record<string, string> = {};
        if (envRaw) {
          for (const [key, value] of Object.entries(envRaw)) {
            if (typeof value === "string") {
              env[key] = value;
            }
          }
        }
        state.nextDeploySeq += 1;
        const id = `dpl_emu_${ctx.namespace}_${String(state.nextDeploySeq).padStart(4, "0")}`;
        const projectId = `prj_emu_${name}`;
        const deployment: EmulatedVercelDeployment = {
          id,
          projectId,
          name,
          url: `${name}-${id}.emulator.vercel.local`,
          framework: asString(settings?.framework) ?? null,
          env,
          fileCount: files.length,
          pollCount: 0,
          failOnBuild: name.includes("fail-build"),
        };
        state.deployments[id] = deployment;
        pruneRecordCap(state.deployments, 100);
        ctx.save();
        sendJson(res, 200, {
          id: deployment.id,
          projectId: deployment.projectId,
          name: deployment.name,
          url: deployment.url,
          readyState: "QUEUED",
        });
        return;
      }

      const detailMatch = /^\/v13\/deployments\/([^/]+)$/.exec(req.pathname);
      if (req.method === "GET" && detailMatch) {
        const deployId = decodeURIComponent(detailMatch[1] ?? "");
        const deployment = ownGet(state.deployments, deployId);
        if (!deployment) {
          sendJson(res, 404, { error: { message: "Deployment not found" } });
          return;
        }
        deployment.pollCount += 1;
        ctx.save();
        const readyState = readyStateForPoll(deployment);
        sendJson(res, 200, {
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

      const eventsMatch = /^\/v3\/deployments\/([^/]+)\/events$/.exec(req.pathname);
      if (req.method === "GET" && eventsMatch) {
        const deployId = decodeURIComponent(eventsMatch[1] ?? "");
        const deployment = ownGet(state.deployments, deployId);
        if (!deployment) {
          sendJson(res, 404, { error: { message: "Deployment not found" } });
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
        sendJson(res, 200, events);
        return;
      }

      sendJson(res, 404, { error: { message: `Unmatched Vercel emulator route: ${req.method} ${req.pathname}` } });
    },
  });
}
