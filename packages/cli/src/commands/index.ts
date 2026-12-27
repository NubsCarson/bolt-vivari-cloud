import { defineLazyCommand, type RegisteredCommand } from "../runner.ts";
import { statusCommand } from "./status.ts";

const deployCommand = defineLazyCommand({
  name: "deploy",
  summary: "Plan, deploy, verify, or destroy Cloudflare infrastructure via Alchemy",
  usage: "pnpm cli deploy [--stage <name>] [--dry-run] [--verify] [--destroy] [--url <url>] [--json]",
  flags: {
    stage: {
      kind: "string",
      short: "s",
      description: "Target stage (defaults to worktree-scoped dev_<user>_<worktree>)",
    },
    "dry-run": {
      kind: "boolean",
      description: "Run `alchemy plan` without mutating cloud resources",
    },
    verify: {
      kind: "boolean",
      description: "Verify live HTTP endpoints after deploy (or verify --url directly)",
    },
    destroy: {
      kind: "boolean",
      description: "Destroy resources for the target stage",
    },
    url: {
      kind: "string",
      description: "Explicit base URL to verify when running --verify",
    },
  },
  load: async () => (await import("./deploy.ts")).runDeploy,
});

const deviceCommand = defineLazyCommand({
  name: "device",
  summary: "Serve the app on the local network with hot reload, and print a QR code for a phone",
  usage: "pnpm cli device [--app <path>] [--port <number>] [--host <address>] [--ios] [--android] [--target <device>] [--https] [--json]",
  flags: {
    app: {
      kind: "string",
      short: "a",
      description: "App package to serve (defaults to apps/app)",
    },
    port: {
      kind: "string",
      short: "p",
      description: "Port to serve on, and no other (defaults to the app's Vite port, or the next free one)",
    },
    host: {
      kind: "string",
      description: "IPv4 address to serve on (defaults to every network address, Wi-Fi and Ethernet listed first)",
    },
    ios: {
      kind: "boolean",
      description: "Open the app in an iOS Simulator, booting one if none is",
    },
    android: {
      kind: "boolean",
      description: "Open the app in an Android emulator, or a phone attached over USB, booting the only AVD if none is attached",
    },
    target: {
      kind: "string",
      description: "The simulator's name or UDID, or the AVD's name or adb serial, to open with --ios or --android",
    },
    https: {
      kind: "boolean",
      description: "Serve over HTTPS with a self-signed certificate, for what a phone's browser allows only on a secure page",
    },
  },
  load: async () => (await import("./device.ts")).runDevice,
});

const prepareVivariCommand = defineLazyCommand({
  name: "prepare-vivari",
  summary: "Prepare Vivari preview service worker, bridge files, and Bug A Request-shimmed worker assets",
  usage: "pnpm cli prepare-vivari [--app <path>] [--force] [--offline] [--sync-public] [--json]",
  flags: {
    app: {
      kind: "string",
      short: "a",
      description: "App package directory to prepare (defaults to apps/app)",
    },
    force: {
      kind: "boolean",
      description: "Rebuild cached Vivari bridge files and npm pack even if already stamped",
    },
    offline: {
      kind: "boolean",
      description: "Skip remote GitHub fetch when local bridge cache is unavailable",
    },
    "sync-public": {
      kind: "boolean",
      description: "Also mirror worker assets and vendor pack into public/assets and public/vendor",
    },
  },
  load: async () => (await import("./prepare-vivari.ts")).runPrepareVivari,
});

const doctorCloudCommand = defineLazyCommand({
  name: "doctor-cloud",
  summary: "Check Vivari assets, Bug A shim, cloud env readiness, and Cloudflare/Alchemy status without printing secrets",
  usage: "pnpm cli doctor-cloud [--app <path>] [--env-file <path>] [--strict] [--verify-live] [--json]",
  flags: {
    app: {
      kind: "string",
      short: "a",
      description: "App package directory to inspect (defaults to apps/app)",
    },
    "env-file": {
      kind: "string",
      description: "Explicit env file to inspect instead of .env/.env.local/.dev.vars + process.env",
    },
    strict: {
      kind: "boolean",
      description: "Exit non-zero unless all production cloud credentials are configured",
    },
    "verify-live": {
      kind: "boolean",
      description: "Probe configured OpenRouter, Stripe, and Cloudflare keys against live APIs without printing secrets",
    },
  },
  load: async () => (await import("./doctor-cloud.ts")).runDoctorCloud,
});

const predeployCheckCommand = defineLazyCommand({
  name: "predeploy-check",
  summary: "Audit production config parity, fail-closed safety rails, and Vivari/build readiness 100% offline",
  usage: "pnpm cli predeploy-check [--app <path>] [--env-file <path>] [--strict] [--json]",
  flags: {
    app: {
      kind: "string",
      short: "a",
      description: "App package directory to inspect (defaults to apps/app)",
    },
    "env-file": {
      kind: "string",
      description: "Candidate production env file to audit offline without printing secrets or calling live APIs",
    },
    strict: {
      kind: "boolean",
      description: "Exit non-zero if any check warns or fails",
    },
  },
  load: async () => (await import("./predeploy-check.ts")).runPredeployCheck,
});

const setupStripeCommand = defineLazyCommand({
  name: "setup-stripe",
  summary: "Idempotently create vibecel Stripe products and prices and write STRIPE_PRICE_* keys into .env",
  usage: "pnpm cli setup-stripe [--dry-run] [--env-file <path>] [--json]",
  flags: {
    "dry-run": {
      kind: "boolean",
      description: "Print planned Stripe products and prices without calling Stripe or writing .env",
    },
    "env-file": {
      kind: "string",
      description: "Target env file to read and update (defaults to repo root .env)",
    },
  },
  load: async () => (await import("./setup-stripe.ts")).runSetupStripe,
});

const verifyVivariCommand = defineLazyCommand({
  name: "verify-vivari",
  summary: "Run live Chromium Playwright E2E proofs for Bug A (Next.js App Router JSON) and Bug B (blank iframe crash recovery)",
  usage: "pnpm cli verify-vivari [--only <bug-a|bug-b>] [--json]",
  flags: {
    only: {
      kind: "string",
      description: "Run a single proof (bug-a or bug-b)",
    },
  },
  load: async () => (await import("./verify-vivari.ts")).runVerifyVivari,
});

export const commands: readonly RegisteredCommand[] = [
  statusCommand,
  deployCommand,
  deviceCommand,
  prepareVivariCommand,
  doctorCloudCommand,
  predeployCheckCommand,
  setupStripeCommand,
  verifyVivariCommand,
];
