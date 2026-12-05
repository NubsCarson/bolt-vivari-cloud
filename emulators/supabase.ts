import {
  sendEmulatorJson,
  startLoopbackEmulator,
  type RunningLoopbackEmulator,
} from "./http-helper.ts";

export interface EmulatedSupabaseProject {
  readonly id: string;
  readonly name: string;
  readonly organization_id: string;
  readonly region: string;
  readonly status: string;
  readonly anonKey: string;
  readonly migrations: Map<string, string>;
  readonly executedQueries: string[];
}

export interface SupabaseEmulatorState {
  readonly validTokens: Set<string>;
  readonly organizations: Array<{ readonly id: string; readonly name: string }>;
  readonly projects: Map<string, EmulatedSupabaseProject>;
}

export interface SupabaseEmulatorOptions {
  readonly validToken?: string;
}

function isAuthorized(headers: Readonly<Record<string, string>>, validTokens: Set<string>): boolean {
  const auth = headers.authorization ?? "";
  if (!auth.startsWith("Bearer ")) {
    return false;
  }
  return validTokens.has(auth.slice(7).trim());
}

export async function startSupabaseEmulator(
  options: SupabaseEmulatorOptions = {},
): Promise<RunningLoopbackEmulator<SupabaseEmulatorState>> {
  const token = options.validToken ?? "sbp_emulator_test_token";

  return startLoopbackEmulator<SupabaseEmulatorState>({
    createInitialState: () => {
      const projects = new Map<string, EmulatedSupabaseProject>();
      projects.set("emuproj001", {
        id: "emuproj001",
        name: "Emulator Primary DB",
        organization_id: "org_emu_01",
        region: "us-east-1",
        status: "ACTIVE_HEALTHY",
        anonKey: "emu_anon_key_primary_001",
        migrations: new Map<string, string>(),
        executedQueries: [],
      });
      return {
        validTokens: new Set([token]),
        organizations: [{ id: "org_emu_01", name: "Emulator Studio Org" }],
        projects,
      };
    },
    handleRequest: (ctx, res) => {
      if (!isAuthorized(ctx.headers, ctx.state.validTokens)) {
        sendEmulatorJson(res, 401, { message: "Invalid Supabase management token" });
        return;
      }

      const normalizedPath = ctx.pathname.replace(/^\/v1/, "");

      if (ctx.method === "GET" && normalizedPath === "/organizations") {
        sendEmulatorJson(res, 200, ctx.state.organizations);
        return;
      }

      if (ctx.method === "GET" && normalizedPath === "/projects") {
        const list = [...ctx.state.projects.values()].map((project) => ({
          id: project.id,
          name: project.name,
          organization_id: project.organization_id,
          region: project.region,
          status: project.status,
        }));
        sendEmulatorJson(res, 200, list);
        return;
      }

      if (ctx.method === "POST" && normalizedPath === "/projects") {
        const rec = (ctx.body ?? {}) as Record<string, unknown>;
        const name = typeof rec.name === "string" && rec.name.trim() ? rec.name.trim() : "new-project";
        const orgId = typeof rec.organization_id === "string" ? rec.organization_id : "org_emu_01";
        const region = typeof rec.region === "string" ? rec.region : "us-east-1";
        const id = `emuproj${String(ctx.state.projects.size + 1).padStart(3, "0")}`;
        const created: EmulatedSupabaseProject = {
          id,
          name,
          organization_id: orgId,
          region,
          status: "ACTIVE_HEALTHY",
          anonKey: `emu_anon_key_${id}`,
          migrations: new Map<string, string>(),
          executedQueries: [],
        };
        ctx.state.projects.set(id, created);
        sendEmulatorJson(res, 201, {
          id: created.id,
          name: created.name,
          organization_id: created.organization_id,
          region: created.region,
          status: created.status,
        });
        return;
      }

      const keysMatch = /^\/projects\/([^/]+)\/api-keys$/.exec(normalizedPath);
      if (ctx.method === "GET" && keysMatch) {
        const projectId = decodeURIComponent(keysMatch[1] ?? "");
        const project = ctx.state.projects.get(projectId);
        if (!project) {
          sendEmulatorJson(res, 404, { message: "Project not found" });
          return;
        }
        sendEmulatorJson(res, 200, [
          { name: "anon", api_key: project.anonKey },
          { name: "service_role", api_key: `emu_service_role_${project.id}` },
        ]);
        return;
      }

      const queryMatch = /^\/projects\/([^/]+)\/database\/query$/.exec(normalizedPath);
      if (ctx.method === "POST" && queryMatch) {
        const projectId = decodeURIComponent(queryMatch[1] ?? "");
        const project = ctx.state.projects.get(projectId);
        if (!project) {
          sendEmulatorJson(res, 404, { message: "Project not found" });
          return;
        }
        const rec = (ctx.body ?? {}) as Record<string, unknown>;
        const sql = typeof rec.query === "string" ? rec.query.trim() : "";
        if (!sql) {
          sendEmulatorJson(res, 400, { message: "SQL query is required" });
          return;
        }
        if (sql.includes("SYNTAX_ERROR_TRIGGER")) {
          sendEmulatorJson(res, 400, { message: "syntax error at or near SYNTAX_ERROR_TRIGGER" });
          return;
        }
        project.executedQueries.push(sql);

        if (sql.startsWith("SELECT name, sha256 FROM public._vivari_migrations")) {
          const rows = [...project.migrations.entries()].map(([name, sha256]) => ({
            name,
            sha256,
          }));
          sendEmulatorJson(res, 200, rows);
          return;
        }

        const insertMatch =
          /^INSERT INTO public\._vivari_migrations \(name, sha256\) VALUES \('([^']+)', '([^']+)'\);?$/.exec(
            sql,
          );
        if (insertMatch) {
          const migrationName = (insertMatch[1] ?? "").replaceAll("''", "'");
          const sha256 = (insertMatch[2] ?? "").replaceAll("''", "'");
          project.migrations.set(migrationName, sha256);
          sendEmulatorJson(res, 200, []);
          return;
        }

        sendEmulatorJson(res, 200, []);
      }
    },
  });
}
