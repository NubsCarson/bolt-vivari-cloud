export const MAX_PROJECT_FILES_CHARS = 96_000;
const MAX_LEFT_OUT_NAMES = 100;

const SECRET_FILE = /(?:^|\/)(?:\.env[^/]*|\.dev\.vars|\.npmrc)$/i;
const LOCK_FILE = /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|[^/]+\.lockb?)$/i;
const MEDIA_FILE =
  /\.(?:png|jpe?g|gif|webp|avif|ico|bmp|woff2?|ttf|otf|eot|mp3|wav|ogg|mp4|webm|pdf|zip|wasm)$/i;
const INSTALLED_FILE = /(?:^|\/)node_modules\//;
const CORE_FILE = /(?:^|\/)(?:package\.json|index\.html|(?:app|main)\.[cm]?[jt]sx?)$|\.(?:css|scss|sass|less)$/i;
const CODE_FILE = /\.(?:[cm]?[jt]sx?|html?|vue|svelte|astro)$/i;

export const RUNNING_APP_NOTE =
  'Vibecel installs and starts the app by itself and shows it next to the chat. Never tell the person to run commands, install packages or start a server. Talk about env vars only when the app needs a key that the person must add, and then tell them to add it under "Environment variables" in Vibecel. Mention VibeCloud only when the person asks for accounts, a shared database, file storage or payments.';

export const EXISTING_APP_BUILD_NOTE =
  "This project already holds an app. Its current files follow, as they are saved right now, with every change the person made by hand. Change only what the person asked for. Keep everything else exactly as it is: texts, example data, names, colours, layout, design and features. Write only the files that change, each one complete, and start from the file below, never from memory.";

export const EXISTING_APP_DISCUSS_NOTE =
  "This project already holds an app. Its current files follow, as they are saved right now, with every change the person made by hand. Answer from these files.";

export interface ProjectFilesForAi {
  readonly whole: readonly (readonly [path: string, content: string])[];
  readonly leftOut: readonly string[];
}

export function isNeverSentToAi(path: string): boolean {
  return SECRET_FILE.test(path) || LOCK_FILE.test(path) || MEDIA_FILE.test(path);
}

function rankFile(path: string, firstPaths: readonly string[]): number {
  const picked = firstPaths.indexOf(path);
  if (picked >= 0) return picked;
  if (CORE_FILE.test(path)) return firstPaths.length;
  return firstPaths.length + (CODE_FILE.test(path) ? 1 : 2);
}

export function formatFileForAi(path: string, content: string, label = "FILE"): string {
  return `--- ${label}: ${path} ---\n${content}`;
}

export function chooseProjectFiles(
  files: Readonly<Record<string, string>>,
  firstPaths: readonly string[] = [],
  maxChars = MAX_PROJECT_FILES_CHARS,
): ProjectFilesForAi {
  const whole: (readonly [string, string])[] = [];
  const leftOut: string[] = [];
  let used = 0;
  const ordered = Object.entries(files)
    .filter(([path]) => !INSTALLED_FILE.test(path))
    .map(([path, content]) => ({ path, content, rank: rankFile(path, firstPaths) }))
    .sort((a, b) => a.rank - b.rank || a.path.localeCompare(b.path));
  for (const { path, content } of ordered) {
    const size = formatFileForAi(path, content, "PINNED FILE").length + 2;
    if (isNeverSentToAi(path) || used + size > maxChars) {
      leftOut.push(path);
    } else {
      whole.push([path, content]);
      used += size;
    }
  }
  return { whole, leftOut };
}

export function describeLeftOutFiles(leftOut: readonly string[]): string | null {
  if (leftOut.length === 0) return null;
  const more = leftOut.length - MAX_LEFT_OUT_NAMES;
  const names = leftOut.slice(0, MAX_LEFT_OUT_NAMES).join(", ") + (more > 0 ? ` and ${String(more)} more` : "");
  return `Files left out (the project has them, you see only their names): ${names}. Never write or replace a file you cannot see. If the request needs one of them, name the file and say what should change in it.`;
}
