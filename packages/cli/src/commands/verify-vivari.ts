import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { CliContext, CommandResult } from "../runner.ts";

export interface VerifyVivariFlags {
  readonly only?: string;
}

export function runVerifyVivari(
  args: { readonly flags: VerifyVivariFlags; readonly positionals: readonly string[] },
  ctx: CliContext,
): Promise<CommandResult> {
  const scriptPath = path.join(ctx.rootDir, "tests/e2e/vivari-bugs.e2e.mjs");
  if (!fs.existsSync(scriptPath)) {
    return Promise.resolve({
      ok: false,
      message: `Missing Vivari E2E proof script at ${path.relative(ctx.rootDir, scriptPath)}.`,
    });
  }

  const only = args.flags.only?.trim();
  if (only && only !== "bug-a" && only !== "bug-b") {
    return Promise.resolve({
      ok: false,
      message: `Invalid --only value "${only}". Expected "bug-a" or "bug-b".`,
      exitCode: 2,
    });
  }

  const scriptArgs = [scriptPath, "--json", ...(only ? ["--only", only] : [])];

  return new Promise<CommandResult>((resolve) => {
    const child = spawn(process.execPath, scriptArgs, {
      cwd: ctx.rootDir,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdoutChunks.push(chunk);
    });
    child.stderr.on("data", (chunk: string) => {
      stderrChunks.push(chunk);
    });
    child.once("error", (error) => {
      resolve({ ok: false, message: error.message, exitCode: 1 });
    });
    child.once("close", (code) => {
      const rawOut = stdoutChunks.join("").trim();
      const rawErr = stderrChunks.join("").trim();
      let parsed: Record<string, unknown> | null;
      try {
        parsed = JSON.parse(rawOut) as Record<string, unknown>;
      } catch {
        parsed = null;
      }

      if (code === 0 && parsed) {
        const summaryLines: string[] = ["Vivari live Chromium E2E proofs passed."];
        if (typeof parsed.totalMs === "number") {
          summaryLines.push(`Total wall time: ${(parsed.totalMs / 1000).toFixed(1)}s`);
        }
        resolve({ ok: true, data: parsed, lines: summaryLines });
        return;
      }

      resolve({
        ok: false,
        message: rawErr || rawOut || `Vivari E2E verification exited with code ${String(code ?? 1)}.`,
        ...(parsed ? { data: parsed } : {}),
        exitCode: code ?? 1,
      });
    });
  });
}
