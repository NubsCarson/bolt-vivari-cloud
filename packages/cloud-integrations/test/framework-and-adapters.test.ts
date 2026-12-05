import { describe, expect, test } from "vitest";
import {
  buildSupabasePublicEnv,
  buildVercelDeploymentPayload,
  CloudIntegrationError,
  computeMigrationHash,
  createDemoCloudAdapter,
  createElizaCloudAdapterStub,
  detectFrameworkFromFiles,
  formatDotEnvFile,
  isElizaCloudComingSoonError,
  maskAccountLabel,
  sanitizeProjectName,
  validateSqlMigration,
} from "../src/index.ts";

describe("framework detection and env utilities", () => {
  test("detects Vite project with Supabase client and pnpm install", () => {
    const info = detectFrameworkFromFiles({
      "package.json": JSON.stringify({
        name: "invoice-studio",
        dependencies: {
          react: "^19.0.0",
          "@supabase/supabase-js": "^2.49.0",
        },
        devDependencies: {
          vite: "^8.0.0",
        },
      }),
      "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
      "vite.config.ts": "export default {};",
    });

    expect(info.framework).toBe("vite");
    expect(info.vercelFramework).toBe("vite");
    expect(info.buildCommand).toBe("vite build");
    expect(info.outputDirectory).toBe("dist");
    expect(info.installCommand).toBe("pnpm install");
    expect(info.envPrefix).toBe("VITE_");
    expect(info.hasSupabaseClient).toBe(true);
    expect(info.packageName).toBe("invoice-studio");
  });

  test("detects Next.js project from dependency or config file", () => {
    const fromDep = detectFrameworkFromFiles({
      "package.json": JSON.stringify({
        name: "next-crm",
        dependencies: { next: "^15.2.0", react: "^19.0.0" },
      }),
      "package-lock.json": "{}",
    });
    expect(fromDep.framework).toBe("nextjs");
    expect(fromDep.vercelFramework).toBe("nextjs");
    expect(fromDep.buildCommand).toBe("next build");
    expect(fromDep.outputDirectory).toBe(".next");
    expect(fromDep.envPrefix).toBe("NEXT_PUBLIC_");
    expect(fromDep.installCommand).toBe("npm install");

    const fromConfigOnly = detectFrameworkFromFiles({
      "next.config.mjs": "export default {};",
      "package.json": "{not valid json",
    });
    expect(fromConfigOnly.framework).toBe("nextjs");
    expect(fromConfigOnly.packageName).toBeNull();
  });

  test("falls back to static site when no framework markers exist", () => {
    const info = detectFrameworkFromFiles({
      "index.html": "<!doctype html><h1>Hello</h1>",
    });
    expect(info.framework).toBe("static");
    expect(info.vercelFramework).toBeNull();
    expect(info.buildCommand).toBeNull();
    expect(info.outputDirectory).toBe(".");
  });

  test("builds dual Vite + Next.js Supabase public env bundle and formats .env.local", () => {
    const env = buildSupabasePublicEnv("https://proj123.supabase.co/", "anon_public_key_123");
    expect(env).toEqual({
      VITE_SUPABASE_URL: "https://proj123.supabase.co",
      VITE_SUPABASE_ANON_KEY: "anon_public_key_123",
      NEXT_PUBLIC_SUPABASE_URL: "https://proj123.supabase.co",
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon_public_key_123",
      SUPABASE_URL: "https://proj123.supabase.co",
      SUPABASE_ANON_KEY: "anon_public_key_123",
    });

    const dotEnv = formatDotEnvFile({
      VITE_SUPABASE_URL: env.VITE_SUPABASE_URL ?? "",
      APP_TITLE: "Maya Studio CRM",
    });
    expect(dotEnv).toBe('APP_TITLE="Maya Studio CRM"\nVITE_SUPABASE_URL=https://proj123.supabase.co\n');
  });

  test("computes deterministic SHA-256 migration hashes and validates migration inputs", () => {
    const hashLf = computeMigrationHash({
      name: "001_init.sql",
      sql: "CREATE TABLE items (id uuid primary key);\n",
    });
    const hashCrlf = computeMigrationHash({
      name: " 001_init.sql ",
      sql: "  CREATE TABLE items (id uuid primary key);\r\n  ",
    });
    const hashChanged = computeMigrationHash({
      name: "001_init.sql",
      sql: "CREATE TABLE items (id uuid primary key, title text);",
    });

    expect(hashLf).toMatch(/^[0-9a-f]{64}$/);
    expect(hashLf).toBe(hashCrlf);
    expect(hashLf).not.toBe(hashChanged);

    expect(validateSqlMigration({ name: "001_init.sql", sql: "SELECT 1;" }).valid).toBe(true);
    expect(validateSqlMigration({ name: "", sql: "SELECT 1;" }).valid).toBe(false);
    expect(validateSqlMigration({ name: "../bad.sql", sql: "SELECT 1;" }).valid).toBe(false);
    expect(validateSqlMigration({ name: "002_empty.sql", sql: "   \n  " }).valid).toBe(false);
  });

  test("constructs sanitized Vercel deployment payload with framework settings and filtered files", () => {
    const payload = buildVercelDeploymentPayload({
      userId: "usr_1",
      workspaceId: "ws_1",
      projectName: "Maya Invoice Tracker!!",
      files: {
        "package.json": JSON.stringify({
          name: "maya-invoice",
          dependencies: { next: "15.2.0" },
        }),
        "app/page.tsx": "export default function Page() { return <main>Hi</main>; }",
        ".env.local": "SUPABASE_SERVICE_ROLE=never-upload",
        "node_modules/pkg/index.js": "module.exports = 1;",
        "../outside.txt": "escape",
      },
      env: {
        NEXT_PUBLIC_SUPABASE_URL: "https://proj123.supabase.co",
        NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon_abc",
        "bad-key": "ignored",
        EMPTY_VAL: "",
      },
    });

    expect(payload.name).toBe("maya-invoice-tracker");
    expect(payload.projectSettings.framework).toBe("nextjs");
    expect(payload.projectSettings.buildCommand).toBe("next build");
    expect(payload.projectSettings.outputDirectory).toBe(".next");
    expect(payload.files.map((item) => item.file)).toEqual(["app/page.tsx", "package.json"]);
    expect(payload.skippedFiles).toEqual(["../outside.txt", ".env.local", "node_modules/pkg/index.js"]);
    expect(payload.env).toEqual({
      NEXT_PUBLIC_SUPABASE_URL: "https://proj123.supabase.co",
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon_abc",
    });
    expect(payload.build.env).toEqual(payload.env);
  });

  test("rejects empty deployable file set and formats labels safely", () => {
    expect(() =>
      buildVercelDeploymentPayload({
        userId: "usr_1",
        workspaceId: "ws_1",
        projectName: "x",
        files: { ".env": "SECRET=1" },
        env: {},
      }),
    ).toThrow(CloudIntegrationError);

    expect(sanitizeProjectName("a")).toBe("vivari-a");
    expect(maskAccountLabel("maya.lin@studio.example")).toBe("ma***@studio.example");
  });
});

describe("DemoCloudAdapter", () => {
  test("supports full zero-credential Supabase and Vercel sandbox lifecycle", async () => {
    const demo = createDemoCloudAdapter({ stepDelayMs: 0 });
    const initialProjects = await demo.listDatabases("usr_demo_1");
    expect(initialProjects.length).toBeGreaterThanOrEqual(1);

    const binding = await demo.provisionDatabase("usr_demo_1", {
      name: "Client Portal DB",
      region: "us-west-1",
    });
    expect(binding.provider).toBe("demo");
    expect(binding.publicEnv.VITE_SUPABASE_URL).toContain(binding.projectId);
    expect(binding.publicEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY).toMatch(/^demo_anon_/);

    const bound = await demo.bindDatabase("usr_demo_1", binding.projectId);
    expect(bound.publicEnv).toEqual(binding.publicEnv);

    const firstMigration = {
      name: "001_create_invoices.sql",
      sql: "CREATE TABLE invoices (id uuid primary key, amount_cents integer not null);",
    };
    const firstApply = await demo.applyMigrationsDetailed("usr_demo_1", binding.projectId, [
      firstMigration,
    ]);
    expect(firstApply.error).toBeUndefined();
    expect(firstApply.applied).toEqual(["001_create_invoices.sql"]);
    expect(firstApply.hashes[0]?.sha256).toBe(computeMigrationHash(firstMigration));

    const repeatApply = await demo.applyMigrationsDetailed("usr_demo_1", binding.projectId, [
      firstMigration,
    ]);
    expect(repeatApply.error).toBeUndefined();
    expect(repeatApply.applied).toEqual([]);
    expect(repeatApply.skipped).toEqual(["001_create_invoices.sql"]);

    const driftApply = await demo.applyMigrations("usr_demo_1", binding.projectId, [
      { name: "001_create_invoices.sql", sql: "DROP TABLE invoices;" },
    ]);
    expect(driftApply.error).toContain("hash mismatch");

    const deploy = await demo.deployWorkspace({
      userId: "usr_demo_1",
      workspaceId: "ws_demo_1",
      projectName: "Client Portal",
      files: {
        "package.json": JSON.stringify({ name: "client-portal", devDependencies: { vite: "^8.0.0" } }),
        "src/main.tsx": "export const ready = true;",
      },
      env: bound.publicEnv,
    });
    expect(deploy.deployId).toMatch(/^dpl_demo_/);

    const events = [];
    for await (const event of demo.streamDeploymentStatus("usr_demo_1", deploy.deployId)) {
      events.push(event);
    }
    expect(events.map((event) => event.status)).toEqual(["queued", "building", "building", "ready"]);
    const finalEvent = events[events.length - 1];
    expect(finalEvent?.liveUrl).toMatch(/^https:\/\/client-portal-[0-9a-f]{8}\.demo\.vercel\.local$/);
  });
});

describe("ElizaCloudAdapterStub", () => {
  test("throws typed ELIZA_CLOUD_COMING_SOON error across all capabilities with roadmap metadata", async () => {
    const stub = createElizaCloudAdapterStub();
    expect(stub.id).toBe("eliza_cloud");

    const overview = stub.getRoadmapMetadata("overview");
    expect(overview.code).toBe("ELIZA_CLOUD_COMING_SOON");
    expect(overview.phase).toBe("Phase 2B");
    expect(overview.docsPath).toBe("docs/ELIZA_ROADMAP.md");
    expect(overview.plannedCapabilities).toContain("hosted_autonomous_agents");

    const calls: Array<{ readonly capability: string; readonly run: () => Promise<unknown> }> = [
      { capability: "listDatabases", run: () => stub.listDatabases("usr_1") },
      {
        capability: "provisionDatabase",
        run: () => stub.provisionDatabase("usr_1", { name: "agent-db" }),
      },
      { capability: "bindDatabase", run: () => stub.bindDatabase("usr_1", "proj_1") },
      {
        capability: "applyMigrations",
        run: () => stub.applyMigrations("usr_1", "proj_1", [{ name: "001.sql", sql: "SELECT 1;" }]),
      },
      {
        capability: "deployWorkspace",
        run: () =>
          stub.deployWorkspace({
            userId: "usr_1",
            workspaceId: "ws_1",
            projectName: "agent-app",
            files: { "index.html": "<p>hi</p>" },
            env: {},
          }),
      },
      {
        capability: "provisionHostedAgent",
        run: () =>
          stub.provisionHostedAgent({
            userId: "usr_1",
            workspaceId: "ws_1",
            characterJson: { name: "MayaOps" },
            secrets: {},
          }),
      },
      {
        capability: "streamDeploymentStatus",
        run: async () => {
          for await (const event of stub.streamDeploymentStatus("usr_1", "dep_1")) {
            void event;
          }
        },
      },
    ];

    for (const item of calls) {
      let caught: unknown;
      try {
        await item.run();
      } catch (error) {
        caught = error;
      }
      expect(isElizaCloudComingSoonError(caught)).toBe(true);
      if (isElizaCloudComingSoonError(caught)) {
        expect(caught.code).toBe("ELIZA_CLOUD_COMING_SOON");
        expect(caught.statusCode).toBe(501);
        expect(caught.roadmap.requestedCapability).toBe(item.capability);
        expect(caught.roadmap.phase).toBe("Phase 2B");
      }
    }
  });
});
