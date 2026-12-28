export const SLOP_TECH_URL = "https://slop.tech/";

export interface SlopAgentOption {
  readonly id: "claude-desktop" | "antigravity" | "grok-build" | "chatgpt";
  readonly label: string;
}

export const SLOP_AGENT_OPTIONS: readonly SlopAgentOption[] = [
  { id: "claude-desktop", label: "Claude Desktop" },
  { id: "antigravity", label: "Antigravity" },
  { id: "grok-build", label: "Grok Build" },
  { id: "chatgpt", label: "ChatGPT" },
];

function parsePackageDependencies(packageJsonText: string | undefined): ReadonlySet<string> {
  if (!packageJsonText) return new Set();
  try {
    const parsed = JSON.parse(packageJsonText) as {
      readonly dependencies?: Record<string, unknown>;
      readonly devDependencies?: Record<string, unknown>;
    };
    const names = [
      ...Object.keys(parsed.dependencies ?? {}),
      ...Object.keys(parsed.devDependencies ?? {}),
    ];
    return new Set(names.map((name) => name.toLowerCase()));
  } catch {
    return new Set();
  }
}

export function detectProjectStack(files: Readonly<Record<string, string>>): readonly string[] {
  const paths = Object.keys(files);
  const deps = parsePackageDependencies(files["package.json"]);
  const stack: string[] = [];

  if (deps.has("next")) stack.push("Next.js");
  else if (deps.has("react")) stack.push("React");
  else if (deps.has("vue")) stack.push("Vue");
  else if (deps.has("svelte")) stack.push("Svelte");

  if (deps.has("vite") || paths.some((p) => p.startsWith("vite.config."))) stack.push("Vite");
  if (deps.has("typescript") || paths.some((p) => p.endsWith(".ts") || p.endsWith(".tsx"))) {
    stack.push("TypeScript");
  }
  if (deps.has("tailwindcss") || paths.some((p) => p.includes("tailwind.config"))) {
    stack.push("Tailwind CSS");
  }
  if (deps.has("@supabase/supabase-js")) stack.push("Supabase");

  if (stack.length === 0) {
    return paths.some((p) => p.endsWith(".html")) ? ["HTML / CSS / JS"] : ["Web App"];
  }
  return stack;
}

export function buildSlopHandoffPrompt(input: {
  readonly title: string;
  readonly files: Readonly<Record<string, string>>;
  readonly githubRepoUrl?: string | null;
  readonly agentName?: string | null;
}): string {
  const title = input.title.trim() || "Vibecel App";
  const paths = Object.keys(input.files).sort();
  const stack = detectProjectStack(input.files);
  const topFiles = paths.slice(0, 12);
  const remaining = Math.max(0, paths.length - topFiles.length);

  const lines: string[] = [
    input.agentName
      ? `Continue this Vibecel project in ${input.agentName} via slop.tech:`
      : "Continue and ship this Vibecel project on slop.tech:",
    "",
    `Project: ${title}`,
    `Stack: ${stack.join(", ")}`,
    `Files: ${String(paths.length)} total`,
  ];

  if (input.githubRepoUrl) {
    lines.push(`GitHub: ${input.githubRepoUrl}`);
  } else {
    lines.push(
      input.agentName
        ? "Source: The ZIP downloaded from Vibecel."
        : "Source: Not on GitHub yet. slop.tech reads code from a public GitHub repository.",
    );
  }

  if (topFiles.length > 0) {
    lines.push("", "Key files:");
    for (const filePath of topFiles) {
      lines.push(`- ${filePath}`);
    }
    if (remaining > 0) {
      lines.push(`- ...and ${String(remaining)} more`);
    }
  }

  lines.push(
    "",
    "Goal: Set up cloud sandboxes, CI checks, and production hosting (Cloudflare / mobile builds if needed) while preserving existing functionality.",
  );

  return lines.join("\n");
}
