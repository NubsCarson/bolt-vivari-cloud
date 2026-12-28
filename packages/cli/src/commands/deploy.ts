import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { DeploymentReceipt, StageTarget } from "vibestack/alchemy";
import type { CliContext, CommandResult } from "../runner.ts";
import { findBin } from "../workspace.ts";

interface DeployFlags {
  readonly stage: string | undefined;
  readonly "dry-run": boolean;
  readonly verify: boolean;
  readonly destroy: boolean;
  readonly url: string | undefined;
}

interface DeploySummary {
  readonly action: "plan" | "deploy" | "destroy";
  readonly stage: StageTarget["stage"];
  readonly stageKind: StageTarget["kind"];
  readonly config: string;
  readonly exitCode: number;
  readonly url?: string;
  readonly receipt?: DeploymentReceipt;
}

function extractDeployedUrl(output: string): string | undefined {
  const matches = output.match(/https?:\/\/[^\s"'<>]+/g);
  if (!matches) return undefined;
  for (const candidate of matches.toReversed()) {
    if (!candidate.includes("alchemy.run") && !candidate.includes("cloudflare.com/client/v4")) {
      return candidate.replace(/[.,);]+$/, "");
    }
  }
  return undefined;
}

async function runAlchemy(
  bin: string,
  args: readonly string[],
  cwd: string,
  options: { readonly capture: boolean; readonly tee: boolean },
): Promise<{ readonly exitCode: number; readonly output: string; readonly error?: Error }> {
  return new Promise((resolve) => {
    const child = spawn(bin, [...args], {
      cwd,
      env: { ...process.env, ALCHEMY_FAST_DISTILLED: "1" },
      stdio: options.capture ? ["ignore", "pipe", "pipe"] : "inherit",
    });
    const chunks: string[] = [];
    if (options.capture) {
      child.stdout?.setEncoding("utf8");
      child.stderr?.setEncoding("utf8");
      child.stdout?.on("data", (chunk: string) => {
        chunks.push(chunk);
        if (options.tee) process.stdout.write(chunk);
      });
      child.stderr?.on("data", (chunk: string) => {
        chunks.push(chunk);
        if (options.tee) process.stderr.write(chunk);
      });
    }
    child.once("error", (error) => {
      resolve({ exitCode: 1, output: chunks.join(""), error });
    });
    child.once("close", (code) => {
      resolve({ exitCode: code ?? 1, output: chunks.join("") });
    });
  });
}

export async function runDeploy(
  { flags }: { readonly flags: DeployFlags; readonly positionals: readonly string[] },
  ctx: CliContext,
): Promise<CommandResult> {
  if (flags["dry-run"] && flags.destroy) {
    return { ok: false, message: "Cannot combine --dry-run and --destroy.", exitCode: 2 };
  }
  if (flags.stage !== undefined && flags.stage.trim().length === 0) {
    return { ok: false, message: "Flag --stage requires a non-empty stage name.", exitCode: 2 };
  }
  if (flags.url !== undefined && flags.url.trim().length === 0) {
    return { ok: false, message: "Flag --url requires a non-empty URL.", exitCode: 2 };
  }

  const { resolveStage, verifyDeploymentEndpoints } = await import("vibestack/alchemy");
  const configPath = path.join(ctx.rootDir, "alchemy.run.ts");
  const target = resolveStage({ stage: flags.stage, cwd: ctx.rootDir });

  if (flags.verify && flags.url && !flags.destroy && !flags["dry-run"]) {
    const receipt = await verifyDeploymentEndpoints(
      flags.url,
      [{ path: "/", expectedStatus: 200 }],
      { throwOnFailure: false },
    );
    const data: DeploySummary = {
      action: "deploy",
      stage: target.stage,
      stageKind: target.kind,
      config: path.relative(ctx.rootDir, configPath),
      exitCode: receipt.ok ? 0 : 1,
      url: flags.url,
      receipt,
    };
    return receipt.ok
      ? { ok: true, data, lines: [`verified ${flags.url} (${String(receipt.probes.length)} probe(s) ok)`] }
      : { ok: false, message: `Verification failed for ${flags.url}.`, exitCode: 1, data };
  }

  if (!fs.existsSync(configPath)) {
    return { ok: false, message: `No alchemy.run.ts found in ${ctx.rootDir}.`, exitCode: 1 };
  }

  const alchemyBin = findBin(ctx.rootDir, "alchemy");
  if (!alchemyBin) {
    return { ok: false, message: "alchemy binary not found in node_modules/.bin. Run pnpm install.", exitCode: 1 };
  }

  const action: DeploySummary["action"] = flags["dry-run"] ? "plan" : flags.destroy ? "destroy" : "deploy";
  const args = ["--fast-distilled", action, "--stage", flags.stage?.trim() ?? target.stage, "--config", configPath];
  if (action !== "plan") args.push("--yes", "--no-input");
  if (ctx.json) args.push("--log-format", "json");

  const capture = ctx.json || (flags.verify && !flags.url && action === "deploy");
  const result = await runAlchemy(alchemyBin, args, ctx.rootDir, { capture, tee: capture && !ctx.json });

  if (result.error) {
    return { ok: false, message: result.error.message, exitCode: 1 };
  }

  const exitCode = result.exitCode;
  const detectedUrl = flags.url ?? extractDeployedUrl(result.output);

  if (exitCode !== 0) {
    const data: DeploySummary = {
      action,
      stage: target.stage,
      stageKind: target.kind,
      config: path.relative(ctx.rootDir, configPath),
      exitCode,
      ...(detectedUrl ? { url: detectedUrl } : {}),
    };
    return {
      ok: false,
      message: `alchemy ${action} for stage "${target.stage}" exited with code ${String(exitCode)}.`,
      exitCode,
      data,
    };
  }

  let receipt: DeploymentReceipt | undefined;
  if (flags.verify && action === "deploy") {
    if (!detectedUrl) {
      return {
        ok: false,
        message: "Post-deploy verification requested (--verify), but no deployed URL was detected. Pass --url <url> explicitly.",
        exitCode: 1,
      };
    }
    receipt = await verifyDeploymentEndpoints(
      detectedUrl,
      [{ path: "/", expectedStatus: 200 }],
      { throwOnFailure: false },
    );
  }

  const data: DeploySummary = {
    action,
    stage: target.stage,
    stageKind: target.kind,
    config: path.relative(ctx.rootDir, configPath),
    exitCode,
    ...(detectedUrl ? { url: detectedUrl } : {}),
    ...(receipt ? { receipt } : {}),
  };

  if (receipt && !receipt.ok) {
    return { ok: false, message: `Post-deploy verification failed for ${detectedUrl}.`, exitCode: 1, data };
  }

  return {
    ok: true,
    data,
    lines: [`alchemy ${action} succeeded for stage ${target.stage}${detectedUrl ? ` (${detectedUrl})` : ""}`],
  };
}
