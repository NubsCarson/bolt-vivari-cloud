import type { VivariPreviewCheckResult } from "@repo/contracts";
import { z } from "zod";
import { VIVARI_MAX_OUTPUT_CHARS, VIVARI_MAX_TEXT_BYTES } from "./constants.ts";
import { computeContentRevision, formatNumberedLines, normalizeProjectPath, type FilePatchInput } from "./fs-helpers.ts";

export const PROJECT_TOOL_NAMES = [
  "project_list_paths",
  "project_read_file",
  "project_write_file",
  "project_patch_file",
  "project_replace_lines",
  "project_delete_path",
  "project_run_command",
  "project_get_process_output",
  "project_stop_process",
  "project_check_preview",
] as const;

export type ProjectToolName = (typeof PROJECT_TOOL_NAMES)[number];

export interface ProjectToolResult {
  readonly ok: boolean;
  readonly tool: ProjectToolName;
  readonly data: Record<string, unknown>;
  readonly error?: string;
}

export interface ProjectToolHost {
  listFiles(): readonly string[];
  readFile(path: string): Promise<string>;
  writeFile(path: string, content: string): Promise<void>;
  patchFile(path: string, patch: FilePatchInput): Promise<void>;
  deleteFile(path: string): Promise<void>;
  runShell(
    command: string,
    options?: { readonly cwd?: string; readonly background?: boolean; readonly signal?: AbortSignal },
  ): Promise<{ readonly processId: string; readonly exitCode: number | null; readonly output: string; readonly running: boolean }>;
  getProcessOutput(processId: string): {
    readonly processId: string;
    readonly running: boolean;
    readonly exitCode: number | null;
    readonly output: string;
  } | null;
  stopProcess(processId: string): boolean;
  checkPreview(options?: { readonly port?: number; readonly expectedText?: string; readonly signal?: AbortSignal }): Promise<VivariPreviewCheckResult>;
}

const listPathsSchema = z.object({
  path: z.string().optional(),
  limit: z.number().int().min(1).max(500).optional(),
});

const readFileSchema = z.object({
  path: z.string().min(1),
  numbered: z.boolean().optional(),
});

const writeFileSchema = z.object({
  path: z.string().min(1),
  content: z.string(),
});

const patchFileSchema = z.object({
  path: z.string().min(1),
  oldText: z.string().min(1),
  newText: z.string(),
  expectedRevision: z.string().optional(),
});

const replaceLinesSchema = z.object({
  path: z.string().min(1),
  startLine: z.number().int().min(1),
  endLine: z.number().int().min(1),
  newText: z.string(),
  expectedRevision: z.string().optional(),
});

const deletePathSchema = z.object({
  path: z.string().min(1),
});

const runCommandSchema = z.object({
  command: z.string().min(1).max(4000),
  cwd: z.string().optional(),
  purpose: z.enum(["run", "test", "install", "other"]).optional(),
});

const processIdSchema = z.object({
  processId: z.string().min(1),
});

const checkPreviewSchema = z.object({
  port: z.number().int().min(1).max(65535).optional(),
  expectedText: z.string().trim().min(1).max(250).optional(),
});

function truncateOutput(raw: string): { readonly output: string; readonly truncated: boolean } {
  if (raw.length <= VIVARI_MAX_OUTPUT_CHARS) {
    return { output: raw, truncated: false };
  }
  return {
    output: `[earlier output truncated]\n${raw.slice(-VIVARI_MAX_OUTPUT_CHARS)}`,
    truncated: true,
  };
}

export interface ProjectToolExecutor {
  readonly tools: readonly ProjectToolName[];
  executeTool(
    name: ProjectToolName,
    args: Readonly<Record<string, unknown>>,
    signal?: AbortSignal,
  ): Promise<ProjectToolResult>;
}

export function createProjectToolExecutor(host: ProjectToolHost): ProjectToolExecutor {
  return {
    tools: PROJECT_TOOL_NAMES,
    async executeTool(
      name: ProjectToolName,
      args: Readonly<Record<string, unknown>>,
      signal?: AbortSignal,
    ): Promise<ProjectToolResult> {
      try {
        switch (name) {
          case "project_list_paths": {
            const parsed = listPathsSchema.parse(args);
            const prefix = parsed.path && parsed.path !== "." ? `${normalizeProjectPath(parsed.path)}/` : "";
            const limit = parsed.limit ?? 500;
            const filtered = host
              .listFiles()
              .filter((filePath) => !prefix || filePath === prefix.slice(0, -1) || filePath.startsWith(prefix));
            return {
              ok: true,
              tool: name,
              data: { entries: filtered.slice(0, limit), truncated: filtered.length > limit },
            };
          }
          case "project_read_file": {
            const parsed = readFileSchema.parse(args);
            const clean = normalizeProjectPath(parsed.path);
            const content = await host.readFile(clean);
            const revision = await computeContentRevision(content);
            if (parsed.numbered) {
              const { lineCount, numbered } = formatNumberedLines(content);
              return {
                ok: true,
                tool: name,
                data: { path: clean, revision, lineCount, content: numbered },
              };
            }
            return { ok: true, tool: name, data: { path: clean, revision, content } };
          }
          case "project_write_file": {
            const parsed = writeFileSchema.parse(args);
            if (new TextEncoder().encode(parsed.content).byteLength > VIVARI_MAX_TEXT_BYTES) {
              throw new Error(`Content exceeds ${String(VIVARI_MAX_TEXT_BYTES)} bytes.`);
            }
            const clean = normalizeProjectPath(parsed.path);
            await host.writeFile(clean, parsed.content);
            return { ok: true, tool: name, data: { path: clean, written: true } };
          }
          case "project_patch_file": {
            const parsed = patchFileSchema.parse(args);
            const clean = normalizeProjectPath(parsed.path);
            await host.patchFile(clean, {
              oldText: parsed.oldText,
              newText: parsed.newText,
              ...(parsed.expectedRevision ? { expectedRevision: parsed.expectedRevision } : {}),
            });
            return { ok: true, tool: name, data: { path: clean, patched: true } };
          }
          case "project_replace_lines": {
            const parsed = replaceLinesSchema.parse(args);
            const clean = normalizeProjectPath(parsed.path);
            await host.patchFile(clean, {
              lineRange: { start: parsed.startLine, end: parsed.endLine },
              newText: parsed.newText,
              ...(parsed.expectedRevision ? { expectedRevision: parsed.expectedRevision } : {}),
            });
            return { ok: true, tool: name, data: { path: clean, patched: true } };
          }
          case "project_delete_path": {
            const parsed = deletePathSchema.parse(args);
            const clean = normalizeProjectPath(parsed.path);
            await host.deleteFile(clean);
            return { ok: true, tool: name, data: { path: clean, deleted: true } };
          }
          case "project_run_command": {
            const parsed = runCommandSchema.parse(args);
            const result = await host.runShell(parsed.command, {
              ...(parsed.cwd ? { cwd: parsed.cwd } : {}),
              background: parsed.purpose === "run",
              ...(signal ? { signal } : {}),
            });
            const formatted = truncateOutput(result.output);
            return {
              ok: result.exitCode === null || result.exitCode === 0,
              tool: name,
              data: {
                processId: result.processId,
                status: result.running ? "running" : "exited",
                exitCode: result.exitCode,
                output: formatted.output,
                truncated: formatted.truncated,
              },
              ...(result.exitCode !== null && result.exitCode !== 0
                ? { error: `Command exited with code ${String(result.exitCode)}.` }
                : {}),
            };
          }
          case "project_get_process_output": {
            const parsed = processIdSchema.parse(args);
            const status = host.getProcessOutput(parsed.processId);
            if (!status) {
              return { ok: false, tool: name, data: {}, error: `Unknown process: ${parsed.processId}` };
            }
            const formatted = truncateOutput(status.output);
            return {
              ok: status.exitCode === null || status.exitCode === 0,
              tool: name,
              data: {
                processId: status.processId,
                status: status.running ? "running" : "exited",
                exitCode: status.exitCode,
                output: formatted.output,
                truncated: formatted.truncated,
              },
            };
          }
          case "project_stop_process": {
            const parsed = processIdSchema.parse(args);
            const stopped = host.stopProcess(parsed.processId);
            return {
              ok: stopped,
              tool: name,
              data: { processId: parsed.processId, stopped },
              ...(stopped ? {} : { error: `Unknown process: ${parsed.processId}` }),
            };
          }
          case "project_check_preview": {
            const parsed = checkPreviewSchema.parse(args);
            const result = await host.checkPreview({
              ...(parsed.port !== undefined ? { port: parsed.port } : {}),
              ...(parsed.expectedText ? { expectedText: parsed.expectedText } : {}),
              ...(signal ? { signal } : {}),
            });
            return {
              ok: result.passed,
              tool: name,
              data: { ...result },
              ...(result.passed ? {} : { error: result.errors.join("; ") || "Preview check failed." }),
            };
          }
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { ok: false, tool: name, data: {}, error: message };
      }
    },
  };
}
