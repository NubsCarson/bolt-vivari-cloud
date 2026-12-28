import type { AgentRuntimeAdapter, RuntimeAdapterId } from "@repo/contracts";
import { ElizaOSRuntimeAdapterStub, type ElizaOSRuntimeStubOptions } from "./elizaos-stub.ts";
import { MockDemoRuntimeAdapter } from "./mock-demo.ts";
import { PlatformGatewayAdapter, type PlatformGatewayConfig } from "./platform-gateway.ts";

export interface GatewayEnvMap {
  readonly OPENROUTER_API_KEY?: string;
  readonly ANTHROPIC_API_KEY?: string;
  readonly OPENAI_API_KEY?: string;
  readonly GEMINI_API_KEY?: string;
  readonly APP_PUBLIC_ORIGIN?: string;
}

export function readGatewayConfigFromEnv(
  env: GatewayEnvMap,
  overrides: Partial<PlatformGatewayConfig> = {},
): PlatformGatewayConfig {
  return {
    ...(env.OPENROUTER_API_KEY ? { openRouterApiKey: env.OPENROUTER_API_KEY } : {}),
    ...(env.ANTHROPIC_API_KEY ? { anthropicApiKey: env.ANTHROPIC_API_KEY } : {}),
    ...(env.OPENAI_API_KEY ? { openaiApiKey: env.OPENAI_API_KEY } : {}),
    ...(env.GEMINI_API_KEY ? { geminiApiKey: env.GEMINI_API_KEY } : {}),
    ...(env.APP_PUBLIC_ORIGIN ? { appReferer: env.APP_PUBLIC_ORIGIN } : {}),
    ...overrides,
  };
}

export function hasConfiguredCloudProvider(config: PlatformGatewayConfig): boolean {
  const keys = [
    config.openRouterApiKey,
    config.anthropicApiKey,
    config.openaiApiKey,
    config.geminiApiKey,
  ];
  return keys.some((key) => typeof key === "string" && key.trim().length > 0);
}

export interface CreateAgentRuntimeAdapterOptions {
  readonly mode?: "auto" | RuntimeAdapterId;
  readonly isDemo?: boolean;
  readonly gatewayConfig?: PlatformGatewayConfig;
  readonly elizaOptions?: ElizaOSRuntimeStubOptions;
  readonly projectHoldsAnApp?: () => boolean;
}

export function createAgentRuntimeAdapter(
  options: CreateAgentRuntimeAdapterOptions = {},
): AgentRuntimeAdapter {
  const mode = options.mode ?? "auto";
  const gatewayConfig = options.gatewayConfig ?? {};

  if (mode === "eliza_os") {
    return new ElizaOSRuntimeAdapterStub(options.elizaOptions);
  }
  if (mode === "mock_demo" || options.isDemo) {
    return new MockDemoRuntimeAdapter(options.projectHoldsAnApp);
  }
  if (mode === "platform_gateway" || hasConfiguredCloudProvider(gatewayConfig)) {
    return new PlatformGatewayAdapter(gatewayConfig);
  }
  return new MockDemoRuntimeAdapter(options.projectHoldsAnApp);
}
