import type { ServerResponse } from "node:http";
import {
  asRecord,
  asString,
  bearerToken,
  createEmulatorServer,
  ownGet,
  pruneRecordCap,
  sendJson,
  type EmulatorContext,
  type EmulatorOptions,
  type ParsedRequest,
  type RunningEmulator,
} from "vibestack/emulate";

export interface EmulatedSupabaseProject {
  readonly id: string;
  readonly name: string;
  readonly organization_id: string;
  readonly region: string;
  readonly status: string;
  readonly anonKey: string;
  readonly migrations: Record<string, string>;
  readonly executedQueries: string[];
}

export interface SupabaseEmulatorState {
  readonly validTokens: Set<string>;
  readonly organizations: Array<{ readonly id: string; readonly name: string }>;
  readonly projects: Record<string, EmulatedSupabaseProject>;
  nextProjectSeq: number;
}

export interface SupabaseEmulatorOptions extends EmulatorOptions {
  readonly validToken?: string;
}

export type RunningSupabaseEmulator = RunningEmulator<SupabaseEmulatorState>;

function createDefaultProject(): EmulatedSupabaseProject {
  return {
    id: "emuproj001",
    name: "Emulator Primary DB",
    organization_id: "org_emu_01",
    region: "us-east-1",
    status: "ACTIVE_HEALTHY",
    anonKey: "emu_anon_key_primary_001",
    migrations: Object.create(null) as Record<string, string>,
    executedQueries: [],
  };
}

function handleDatabaseQuery(
  req: ParsedRequest,
  res: ServerResponse,
  ctx: EmulatorContext<SupabaseEmulatorState>,
  projectId: string,
): void {
  const state = ctx.getState();
  const project = ownGet(state.projects, projectId);
  if (!project) {
    sendJson(res, 404, { message: "Project not found" });
    return;
  }
  const body = asRecord(req.body);
  const sql = (asString(body?.query) ?? "").trim();
  if (!sql) {
    sendJson(res, 400, { message: "SQL query is required" });
    return;
  }
  if (sql.includes("SYNTAX_ERROR_TRIGGER")) {
    sendJson(res, 400, { message: "syntax error at or near SYNTAX_ERROR_TRIGGER" });
    return;
  }
  project.executedQueries.push(sql);

  if (sql.startsWith("SELECT name, sha256 FROM public._vivari_migrations")) {
    const rows = Object.entries(project.migrations).map(([name, sha256]) => ({ name, sha256 }));
    ctx.save();
    sendJson(res, 200, rows);
    return;
  }

  const insertMatch =
    /^INSERT INTO public\._vivari_migrations \(name, sha256\) VALUES \('([^']+)', '([^']+)'\);?$/.exec(
      sql,
    );
  if (insertMatch) {
    const migrationName = (insertMatch[1] ?? "").replaceAll("''", "'");
    const sha256 = (insertMatch[2] ?? "").replaceAll("''", "'");
    project.migrations[migrationName] = sha256;
    ctx.save();
    sendJson(res, 200, []);
    return;
  }

  ctx.save();
  sendJson(res, 200, []);
}

export async function startSupabaseEmulator(
  options: SupabaseEmulatorOptions = {},
): Promise<RunningSupabaseEmulator> {
  const initialToken = options.validToken ?? "sbp_emulator_test_token";

  return createEmulatorServer<SupabaseEmulatorState>({
    options,
    createInitial: () => {
      const projects = Object.create(null) as Record<string, EmulatedSupabaseProject>;
      projects.emuproj001 = createDefaultProject();
      return {
        validTokens: new Set<string>([initialToken]),
        organizations: [{ id: "org_emu_01", name: "Emulator Studio Org" }],
        projects,
        nextProjectSeq: 1,
      };
    },
    serializeState: (state) => ({
      validTokens: [...state.validTokens].sort(),
      organizations: state.organizations,
      projects: state.projects,
      nextProjectSeq: state.nextProjectSeq,
    }),
    deserializeState: (raw) => {
      const rec = asRecord(raw);
      const tokens = Array.isArray(rec?.validTokens)
        ? rec.validTokens.filter((item): item is string => typeof item === "string")
        : [initialToken];
      const orgs = Array.isArray(rec?.organizations)
        ? (rec.organizations as Array<{ readonly id: string; readonly name: string }>)
        : [{ id: "org_emu_01", name: "Emulator Studio Org" }];
      const projectsRec = asRecord(rec?.projects) as Record<string, EmulatedSupabaseProject> | undefined;
      return {
        validTokens: new Set<string>(tokens.length > 0 ? tokens : [initialToken]),
        organizations: orgs,
        projects: projectsRec ? { ...projectsRec } : { emuproj001: createDefaultProject() },
        nextProjectSeq: typeof rec?.nextProjectSeq === "number" ? rec.nextProjectSeq : 1,
      };
    },
    defaultFaultBody: (fault) => ({
      message: `Injected Supabase emulator fault (${String(fault.status ?? 503)})`,
    }),
    onRequest: (req, res, ctx) => {
      const state = ctx.getState();
      const token = bearerToken(req.headers);
      if (!token || !state.validTokens.has(token)) {
        sendJson(res, 401, { message: "Invalid Supabase management token" });
        return;
      }

      const normalizedPath = req.pathname.replace(/^\/v1/, "");

      if (req.method === "GET" && normalizedPath === "/organizations") {
        sendJson(res, 200, state.organizations);
        return;
      }

      if (req.method === "GET" && normalizedPath === "/projects") {
        const list = Object.values(state.projects).map((project) => ({
          id: project.id,
          name: project.name,
          organization_id: project.organization_id,
          region: project.region,
          status: project.status,
        }));
        sendJson(res, 200, list);
        return;
      }

      if (req.method === "POST" && normalizedPath === "/projects") {
        const body = asRecord(req.body);
        const name = asString(body?.name)?.trim() || "new-project";
        const orgId = asString(body?.organization_id) ?? "org_emu_01";
        const region = asString(body?.region) ?? "us-east-1";
        state.nextProjectSeq += 1;
        const id = `emuproj${String(state.nextProjectSeq).padStart(3, "0")}`;
        const created: EmulatedSupabaseProject = {
          id,
          name,
          organization_id: orgId,
          region,
          status: "ACTIVE_HEALTHY",
          anonKey: `emu_anon_key_${id}`,
          migrations: Object.create(null) as Record<string, string>,
          executedQueries: [],
        };
        state.projects[id] = created;
        pruneRecordCap(state.projects, 100);
        ctx.save();
        sendJson(res, 201, {
          id: created.id,
          name: created.name,
          organization_id: created.organization_id,
          region: created.region,
          status: created.status,
        });
        return;
      }

      const keysMatch = /^\/projects\/([^/]+)\/api-keys$/.exec(normalizedPath);
      if (req.method === "GET" && keysMatch) {
        const projectId = decodeURIComponent(keysMatch[1] ?? "");
        const project = ownGet(state.projects, projectId);
        if (!project) {
          sendJson(res, 404, { message: "Project not found" });
          return;
        }
        sendJson(res, 200, [
          { name: "anon", api_key: project.anonKey },
          { name: "service_role", api_key: `emu_service_role_${project.id}` },
        ]);
        return;
      }

      const queryMatch = /^\/projects\/([^/]+)\/database\/query$/.exec(normalizedPath);
      if (req.method === "POST" && queryMatch) {
        handleDatabaseQuery(req, res, ctx, decodeURIComponent(queryMatch[1] ?? ""));
        return;
      }

      sendJson(res, 404, { message: `Unmatched Supabase emulator route: ${req.method} ${req.pathname}` });
    },
  });
}
