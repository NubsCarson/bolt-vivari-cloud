import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, test } from "vitest";
import {
  CloudIntegrationError,
  pushWorkspaceToGitHub,
  validateGitHubToken,
  validateVibeCloudApiUrl,
} from "../src/index.ts";

interface GitHubEmulatorHandle {
  readonly origin: string;
  stop(): Promise<void>;
}

interface GitHubEmulatorModule {
  readonly startGitHubEmulator: (options?: {
    readonly validToken?: string;
    readonly defaultUser?: { readonly login?: string; readonly name?: string };
  }) => Promise<GitHubEmulatorHandle>;
}

async function loadGitHubEmulator(): Promise<GitHubEmulatorModule> {
  const emulatorPath = path.resolve(import.meta.dirname, "../../../emulators/github.ts");
  return (await import(pathToFileURL(emulatorPath).href)) as GitHubEmulatorModule;
}

describe("VibeCloud SSRF URL validation", () => {
  test("enforces HTTPS and blocks loopback, link-local, metadata, and RFC1918 targets in production", () => {
    expect(
      validateVibeCloudApiUrl("https://cloud.vibecel.dev/", { allowLocalhost: false }),
    ).toBe("https://cloud.vibecel.dev");

    const blockedInProd = [
      "http://cloud.vibecel.dev",
      "http://127.0.0.1:4326",
      "https://127.0.0.1:4326",
      "https://localhost:4326",
      "https://sub.localhost:4326",
      "https://169.254.169.254/latest/meta-data/",
      "https://10.0.0.12/api",
      "https://172.16.4.2/api",
      "https://192.168.1.5/api",
      "https://100.64.0.1/api",
      "https://0.0.0.0:4326",
      "https://[::1]:4326",
      "https://[::ffff:169.254.169.254]/latest",
      "https://[fc00::1]/api",
      "https://[fe80::1]/api",
      "https://metadata.google.internal/computeMetadata/v1",
      "https://user:pass@cloud.vibecel.dev",
      "file:///etc/passwd",
    ];
    for (const candidate of blockedInProd) {
      expect(() => validateVibeCloudApiUrl(candidate, { allowLocalhost: false })).toThrow(
        CloudIntegrationError,
      );
    }
  });

  test("permits local loopback in dev mode while still blocking metadata and private ranges", () => {
    expect(
      validateVibeCloudApiUrl("http://127.0.0.1:4326/", { allowLocalhost: true }),
    ).toBe("http://127.0.0.1:4326");
    expect(
      validateVibeCloudApiUrl("http://localhost:4326", { allowLocalhost: true }),
    ).toBe("http://localhost:4326");

    expect(() =>
      validateVibeCloudApiUrl("http://169.254.169.254/latest/meta-data", { allowLocalhost: true }),
    ).toThrow(CloudIntegrationError);
    expect(() =>
      validateVibeCloudApiUrl("http://10.0.0.5:4326", { allowLocalhost: true }),
    ).toThrow(CloudIntegrationError);
  });
});

describe("Direct GitHub repository push adapter", () => {
  test("validates token, creates repo, pushes files, updates existing files cleanly, and rejects traversal paths", async () => {
    const { startGitHubEmulator } = await loadGitHubEmulator();
    const github = await startGitHubEmulator({
      validToken: "ghp_real_test_token_123",
      defaultUser: { login: "nubs-builder", name: "Nubs Builder" },
    });
    try {
      const verified = await validateGitHubToken("ghp_real_test_token_123", {
        baseUrl: github.origin,
      });
      expect(verified.valid).toBe(true);
      expect(verified.accountLabel).toBe("@nubs-builder");
      expect(verified.user.login).toBe("nubs-builder");

      await expect(
        validateGitHubToken("ghp_wrong_token", { baseUrl: github.origin }),
      ).rejects.toMatchObject({
        code: "INVALID_TOKEN",
        statusCode: 401,
      });

      const firstPush = await pushWorkspaceToGitHub({
        token: "ghp_real_test_token_123",
        repoName: "Invoice Cockpit",
        isPrivate: true,
        description: "Generated with vibecel",
        baseUrl: github.origin,
        files: {
          "package.json": '{"name":"invoice-cockpit"}\n',
          "src/App.tsx": "export function App() { return <h1>v1</h1>; }\n",
          "node_modules/pkg/index.js": "ignored",
        },
      });
      expect(firstPush.created).toBe(true);
      expect(firstPush.repoFullName).toBe("nubs-builder/invoice-cockpit");
      expect(firstPush.repoUrl).toBe("https://github.com/nubs-builder/invoice-cockpit");
      expect(firstPush.branch).toBe("main");
      expect(firstPush.filesPushed).toBe(2);
      expect(firstPush.skippedFiles).toEqual(["node_modules/pkg/index.js"]);
      expect(firstPush.lastCommitSha).toBeTruthy();

      const secondPush = await pushWorkspaceToGitHub({
        token: "ghp_real_test_token_123",
        repoName: "invoice-cockpit",
        commitMessage: "Update App.tsx to v2",
        baseUrl: github.origin,
        files: {
          "package.json": '{"name":"invoice-cockpit"}\n',
          "src/App.tsx": "export function App() { return <h1>v2</h1>; }\n",
          "README.md": "# Invoice Cockpit\n",
        },
      });
      expect(secondPush.created).toBe(false);
      expect(secondPush.filesPushed).toBe(3);

      await expect(
        pushWorkspaceToGitHub({
          token: "ghp_real_test_token_123",
          repoName: "invoice-cockpit",
          baseUrl: github.origin,
          files: {
            "../.env": "SECRET=1",
          },
        }),
      ).rejects.toMatchObject({
        code: "VALIDATION_ERROR",
        statusCode: 400,
      });
    } finally {
      await github.stop();
    }
  });
});
