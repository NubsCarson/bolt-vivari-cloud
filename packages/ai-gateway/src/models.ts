import {
  ALLOWED_IMAGE_ATTACHMENT_MEDIA_TYPES,
  MAX_IMAGE_ATTACHMENT_BYTES,
  TIER_DEFINITIONS,
  type AgentMessage,
  type ByokProvider,
  type ImageAttachment,
  type ImageAttachmentMediaType,
  type ModelLane,
  type SubscriptionTier,
} from "@repo/contracts";
import { parseImageDataUrl } from "./providers/multimodal.ts";

export const DEFAULT_CLOUD_LANE_MODELS: Readonly<Record<ModelLane, string>> = {
  fast: "google/gemini-3.1-flash-lite",
  frontier_code: "anthropic/claude-sonnet-5.5",
  reasoning: "anthropic/claude-opus-5.5",
};

export const OPENROUTER_LANE_FALLBACK_MODELS: Readonly<Record<ModelLane, readonly string[]>> = {
  fast: [
    "google/gemini-3.1-flash-lite",
    "openai/gpt-5-mini",
    "anthropic/claude-haiku-5.5",
  ],
  frontier_code: [
    "anthropic/claude-sonnet-5.5",
    "openai/gpt-5.4",
    "google/gemini-3.1-pro-preview",
  ],
  reasoning: [
    "anthropic/claude-opus-5.5",
    "openai/o3",
    "openai/gpt-5.4",
  ],
};

export const DIRECT_PROVIDER_LANE_MODELS: Readonly<
  Record<Exclude<ByokProvider, "openrouter">, Readonly<Record<ModelLane, string>>>
> = {
  anthropic: {
    fast: "claude-haiku-5.5",
    frontier_code: "claude-sonnet-5.5",
    reasoning: "claude-opus-5.5",
  },
  openai: {
    fast: "gpt-5-mini",
    frontier_code: "gpt-5.4",
    reasoning: "o3",
  },
  gemini: {
    fast: "gemini-3.1-flash-lite",
    frontier_code: "gemini-3.1-pro-preview",
    reasoning: "gemini-3.1-pro-preview",
  },
};

export interface ModelPricingRates {
  readonly inputMicroUsdPerMillion: number;
  readonly outputMicroUsdPerMillion: number;
  readonly cachedInputMicroUsdPerMillion: number;
}

const DEFAULT_FALLBACK_PRICING: ModelPricingRates = {
  inputMicroUsdPerMillion: 3_000_000,
  outputMicroUsdPerMillion: 15_000_000,
  cachedInputMicroUsdPerMillion: 300_000,
};

export const ACTIVE_MODEL_PRICING_TABLE: Readonly<Record<string, ModelPricingRates>> = {
  "google/gemini-3.1-flash-lite": {
    inputMicroUsdPerMillion: 250_000,
    outputMicroUsdPerMillion: 1_500_000,
    cachedInputMicroUsdPerMillion: 25_000,
  },
  "gemini-3.1-flash-lite": {
    inputMicroUsdPerMillion: 250_000,
    outputMicroUsdPerMillion: 1_500_000,
    cachedInputMicroUsdPerMillion: 25_000,
  },
  "google/gemini-3.1-pro-preview": {
    inputMicroUsdPerMillion: 2_000_000,
    outputMicroUsdPerMillion: 12_000_000,
    cachedInputMicroUsdPerMillion: 200_000,
  },
  "gemini-3.1-pro-preview": {
    inputMicroUsdPerMillion: 2_000_000,
    outputMicroUsdPerMillion: 12_000_000,
    cachedInputMicroUsdPerMillion: 200_000,
  },
  "anthropic/claude-haiku-5.5": {
    inputMicroUsdPerMillion: 100_000,
    outputMicroUsdPerMillion: 500_000,
    cachedInputMicroUsdPerMillion: 10_000,
  },
  "claude-haiku-5.5": {
    inputMicroUsdPerMillion: 100_000,
    outputMicroUsdPerMillion: 500_000,
    cachedInputMicroUsdPerMillion: 10_000,
  },
  "anthropic/claude-sonnet-5.5": {
    inputMicroUsdPerMillion: 2_000_000,
    outputMicroUsdPerMillion: 10_000_000,
    cachedInputMicroUsdPerMillion: 100_000,
  },
  "claude-sonnet-5.5": {
    inputMicroUsdPerMillion: 2_000_000,
    outputMicroUsdPerMillion: 10_000_000,
    cachedInputMicroUsdPerMillion: 100_000,
  },
  "anthropic/claude-sonnet-4.6": {
    inputMicroUsdPerMillion: 3_000_000,
    outputMicroUsdPerMillion: 15_000_000,
    cachedInputMicroUsdPerMillion: 300_000,
  },
  "anthropic/claude-opus-5.5": {
    inputMicroUsdPerMillion: 4_000_000,
    outputMicroUsdPerMillion: 20_000_000,
    cachedInputMicroUsdPerMillion: 200_000,
  },
  "claude-opus-5.5": {
    inputMicroUsdPerMillion: 4_000_000,
    outputMicroUsdPerMillion: 20_000_000,
    cachedInputMicroUsdPerMillion: 200_000,
  },
  "anthropic/claude-opus-4.6": {
    inputMicroUsdPerMillion: 5_000_000,
    outputMicroUsdPerMillion: 25_000_000,
    cachedInputMicroUsdPerMillion: 500_000,
  },
  "openai/gpt-5-mini": {
    inputMicroUsdPerMillion: 250_000,
    outputMicroUsdPerMillion: 2_000_000,
    cachedInputMicroUsdPerMillion: 25_000,
  },
  "gpt-5-mini": {
    inputMicroUsdPerMillion: 250_000,
    outputMicroUsdPerMillion: 2_000_000,
    cachedInputMicroUsdPerMillion: 25_000,
  },
  "openai/gpt-5.4-mini": {
    inputMicroUsdPerMillion: 750_000,
    outputMicroUsdPerMillion: 4_500_000,
    cachedInputMicroUsdPerMillion: 75_000,
  },
  "gpt-5.4-mini": {
    inputMicroUsdPerMillion: 750_000,
    outputMicroUsdPerMillion: 4_500_000,
    cachedInputMicroUsdPerMillion: 75_000,
  },
  "openai/gpt-5.4": {
    inputMicroUsdPerMillion: 2_500_000,
    outputMicroUsdPerMillion: 15_000_000,
    cachedInputMicroUsdPerMillion: 250_000,
  },
  "gpt-5.4": {
    inputMicroUsdPerMillion: 2_500_000,
    outputMicroUsdPerMillion: 15_000_000,
    cachedInputMicroUsdPerMillion: 250_000,
  },
  "openai/gpt-5.3-codex": {
    inputMicroUsdPerMillion: 1_750_000,
    outputMicroUsdPerMillion: 14_000_000,
    cachedInputMicroUsdPerMillion: 175_000,
  },
  "gpt-5.3-codex": {
    inputMicroUsdPerMillion: 1_750_000,
    outputMicroUsdPerMillion: 14_000_000,
    cachedInputMicroUsdPerMillion: 175_000,
  },
  "openai/o3": {
    inputMicroUsdPerMillion: 2_000_000,
    outputMicroUsdPerMillion: 8_000_000,
    cachedInputMicroUsdPerMillion: 500_000,
  },
  o3: {
    inputMicroUsdPerMillion: 2_000_000,
    outputMicroUsdPerMillion: 8_000_000,
    cachedInputMicroUsdPerMillion: 500_000,
  },
};

export const LEGACY_MODEL_PRICING_TABLE: Readonly<Record<string, ModelPricingRates>> = {
  "google/gemini-2.5-flash": {
    inputMicroUsdPerMillion: 150_000,
    outputMicroUsdPerMillion: 600_000,
    cachedInputMicroUsdPerMillion: 37_500,
  },
  "gemini-2.5-flash": {
    inputMicroUsdPerMillion: 150_000,
    outputMicroUsdPerMillion: 600_000,
    cachedInputMicroUsdPerMillion: 37_500,
  },
  "google/gemini-2.5-pro": {
    inputMicroUsdPerMillion: 1_250_000,
    outputMicroUsdPerMillion: 10_000_000,
    cachedInputMicroUsdPerMillion: 312_500,
  },
  "gemini-2.5-pro": {
    inputMicroUsdPerMillion: 1_250_000,
    outputMicroUsdPerMillion: 10_000_000,
    cachedInputMicroUsdPerMillion: 312_500,
  },
  "anthropic/claude-sonnet-4": {
    inputMicroUsdPerMillion: 3_000_000,
    outputMicroUsdPerMillion: 15_000_000,
    cachedInputMicroUsdPerMillion: 300_000,
  },
  "claude-sonnet-4-20250514": {
    inputMicroUsdPerMillion: 3_000_000,
    outputMicroUsdPerMillion: 15_000_000,
    cachedInputMicroUsdPerMillion: 300_000,
  },
  "anthropic/claude-opus-4": {
    inputMicroUsdPerMillion: 15_000_000,
    outputMicroUsdPerMillion: 75_000_000,
    cachedInputMicroUsdPerMillion: 1_500_000,
  },
  "claude-opus-4-20250514": {
    inputMicroUsdPerMillion: 15_000_000,
    outputMicroUsdPerMillion: 75_000_000,
    cachedInputMicroUsdPerMillion: 1_500_000,
  },
  "anthropic/claude-haiku-4.5": {
    inputMicroUsdPerMillion: 1_000_000,
    outputMicroUsdPerMillion: 5_000_000,
    cachedInputMicroUsdPerMillion: 100_000,
  },
  "anthropic/claude-3.5-haiku": {
    inputMicroUsdPerMillion: 800_000,
    outputMicroUsdPerMillion: 4_000_000,
    cachedInputMicroUsdPerMillion: 80_000,
  },
  "claude-3-5-haiku-latest": {
    inputMicroUsdPerMillion: 800_000,
    outputMicroUsdPerMillion: 4_000_000,
    cachedInputMicroUsdPerMillion: 80_000,
  },
  "openai/gpt-4.1": {
    inputMicroUsdPerMillion: 2_000_000,
    outputMicroUsdPerMillion: 8_000_000,
    cachedInputMicroUsdPerMillion: 500_000,
  },
  "gpt-4.1": {
    inputMicroUsdPerMillion: 2_000_000,
    outputMicroUsdPerMillion: 8_000_000,
    cachedInputMicroUsdPerMillion: 500_000,
  },
  "openai/gpt-4.1-mini": {
    inputMicroUsdPerMillion: 400_000,
    outputMicroUsdPerMillion: 1_600_000,
    cachedInputMicroUsdPerMillion: 100_000,
  },
  "gpt-4.1-mini": {
    inputMicroUsdPerMillion: 400_000,
    outputMicroUsdPerMillion: 1_600_000,
    cachedInputMicroUsdPerMillion: 100_000,
  },
};

export const MODEL_PRICING_TABLE: Readonly<Record<string, ModelPricingRates>> = {
  ...LEGACY_MODEL_PRICING_TABLE,
  ...ACTIVE_MODEL_PRICING_TABLE,
};

function findModelPricingInTable(
  table: Readonly<Record<string, ModelPricingRates>>,
  model: string,
  normalized: string,
): ModelPricingRates | null {
  const exact = table[model];
  if (exact) {
    return exact;
  }
  for (const [key, rates] of Object.entries(table)) {
    if (normalized.includes(key.toLowerCase())) {
      return rates;
    }
  }
  return null;
}

export function lookupModelPricing(model: string): ModelPricingRates {
  const normalized = model.toLowerCase();
  return (
    findModelPricingInTable(ACTIVE_MODEL_PRICING_TABLE, model, normalized) ??
    findModelPricingInTable(LEGACY_MODEL_PRICING_TABLE, model, normalized) ??
    DEFAULT_FALLBACK_PRICING
  );
}

export interface WireMaxPrice {
  readonly prompt: number;
  readonly completion: number;
}

export const ZERO_WIRE_MAX_PRICE: WireMaxPrice = {
  prompt: 0,
  completion: 0,
};

export type QuoteValidationErrorCode =
  | "UNPRICED_MODEL"
  | "INVALID_MEDIA_ATTACHMENT"
  | "INVALID_QUOTE_INPUT";

export class QuoteValidationError extends Error {
  readonly code: QuoteValidationErrorCode;

  constructor(code: QuoteValidationErrorCode, message: string) {
    super(message);
    this.name = "QuoteValidationError";
    this.code = code;
  }
}

export interface ParsedImageDimensions {
  readonly width: number;
  readonly height: number;
  readonly mediaType: ImageAttachmentMediaType;
  readonly byteLength: number;
}

export interface QuoteWorstCaseTurnInput {
  readonly lane: ModelLane;
  readonly inputChars?: number;
  readonly inputUtf8Bytes?: number;
  readonly serializedWireText?: string;
  readonly attachments?: readonly ImageAttachment[];
  readonly imageCount?: number;
  readonly maxOutputTokens?: number;
  readonly candidateModels?: readonly string[];
}

export interface QuoteExactWirePayloadInput {
  readonly lane: ModelLane;
  readonly systemPrompt: string;
  readonly messages: readonly AgentMessage[];
  readonly attachments?: readonly ImageAttachment[];
  readonly maxOutputTokens?: number;
  readonly candidateModels?: readonly string[];
}

export interface WorstCaseTurnQuote {
  readonly lane: ModelLane;
  readonly candidateModels: readonly string[];
  readonly textInputUtf8Bytes: number;
  readonly quotedImageCount: number;
  readonly imageInputTokens: number;
  readonly quotedInputTokens: number;
  readonly maxOutputTokens: number;
  readonly maxInputMicroUsdPerMillion: number;
  readonly maxOutputMicroUsdPerMillion: number;
  readonly maxProviderMicroUsd: number;
  readonly maxProviderCents: number;
  readonly maxMarkupCents: number;
  readonly maxTotalCredits: number;
  readonly wireMaxPrice: WireMaxPrice;
}

export interface ClampMaxOutputTokensInput {
  readonly lane: ModelLane;
  readonly inputChars?: number;
  readonly inputUtf8Bytes?: number;
  readonly serializedWireText?: string;
  readonly systemPrompt?: string;
  readonly messages?: readonly AgentMessage[];
  readonly attachments?: readonly ImageAttachment[];
  readonly imageCount?: number;
  readonly desiredMaxOutputTokens: number;
  readonly availableCredits: number;
  readonly candidateModels?: readonly string[];
  readonly minOutputTokens?: number;
}

export const TOKENS_PER_IMAGE_UPPER_BOUND = 2048;
export const SYSTEM_OVERHEAD_TOKENS_UPPER_BOUND = 512;
export const MAX_IMAGE_DIMENSION = 4096;

const UTF8_ENCODER = new TextEncoder();

export function measureUtf8ByteLength(text: string): number {
  return UTF8_ENCODER.encode(text).byteLength;
}

function decodeBase64ToBytes(base64: string): Uint8Array {
  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(base64, "base64"));
  }
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function parsePngDimensions(bytes: Uint8Array): { readonly width: number; readonly height: number } | null {
  if (bytes.byteLength < 24) {
    return null;
  }
  if (
    bytes[0] !== 0x89 ||
    bytes[1] !== 0x50 ||
    bytes[2] !== 0x4e ||
    bytes[3] !== 0x47 ||
    bytes[4] !== 0x0d ||
    bytes[5] !== 0x0a ||
    bytes[6] !== 0x1a ||
    bytes[7] !== 0x0a ||
    bytes[12] !== 0x49 ||
    bytes[13] !== 0x48 ||
    bytes[14] !== 0x44 ||
    bytes[15] !== 0x52
  ) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    width: view.getUint32(16, false),
    height: view.getUint32(20, false),
  };
}

function parseJpegDimensions(bytes: Uint8Array): { readonly width: number; readonly height: number } | null {
  if (bytes.byteLength < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 2;
  while (offset + 1 < bytes.byteLength) {
    while (offset < bytes.byteLength && bytes[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= bytes.byteLength) {
      break;
    }
    const marker = bytes[offset] ?? 0;
    offset += 1;
    if (marker === 0xd9 || marker === 0xda) {
      break;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      continue;
    }
    if (offset + 2 > bytes.byteLength) {
      break;
    }
    const segLen = view.getUint16(offset, false);
    if (segLen < 2 || offset + segLen > bytes.byteLength) {
      break;
    }
    const isSof =
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc;
    if (isSof && offset + 7 <= bytes.byteLength) {
      return {
        height: view.getUint16(offset + 3, false),
        width: view.getUint16(offset + 5, false),
      };
    }
    offset += segLen;
  }
  return null;
}

function parseWebpDimensions(bytes: Uint8Array): { readonly width: number; readonly height: number } | null {
  if (bytes.byteLength < 25) {
    return null;
  }
  if (
    bytes[0] !== 0x52 ||
    bytes[1] !== 0x49 ||
    bytes[2] !== 0x46 ||
    bytes[3] !== 0x46 ||
    bytes[8] !== 0x57 ||
    bytes[9] !== 0x45 ||
    bytes[10] !== 0x42 ||
    bytes[11] !== 0x50
  ) {
    return null;
  }
  const chunk = String.fromCharCode(
    bytes[12] ?? 0,
    bytes[13] ?? 0,
    bytes[14] ?? 0,
    bytes[15] ?? 0,
  );
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (chunk === "VP8 " && bytes.byteLength >= 30) {
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) {
      return null;
    }
    return {
      width: view.getUint16(26, true) & 0x3fff,
      height: view.getUint16(28, true) & 0x3fff,
    };
  }
  if (chunk === "VP8L" && bytes.byteLength >= 25 && bytes[20] === 0x2f) {
    const bits = view.getUint32(21, true);
    return {
      width: (bits & 0x3fff) + 1,
      height: ((bits >>> 14) & 0x3fff) + 1,
    };
  }
  if (chunk === "VP8X" && bytes.byteLength >= 30) {
    const widthMinus1 = (bytes[24] ?? 0) | ((bytes[25] ?? 0) << 8) | ((bytes[26] ?? 0) << 16);
    const heightMinus1 = (bytes[27] ?? 0) | ((bytes[28] ?? 0) << 8) | ((bytes[29] ?? 0) << 16);
    return {
      width: widthMinus1 + 1,
      height: heightMinus1 + 1,
    };
  }
  return null;
}

export function parseImageDimensions(attachment: ImageAttachment): ParsedImageDimensions {
  if (!(ALLOWED_IMAGE_ATTACHMENT_MEDIA_TYPES as readonly string[]).includes(attachment.mediaType)) {
    throw new QuoteValidationError(
      "INVALID_MEDIA_ATTACHMENT",
      `Unsupported image media type: ${String(attachment.mediaType)}.`,
    );
  }
  const parsed = parseImageDataUrl(attachment.dataUrl);
  if (!parsed || parsed.mediaType !== attachment.mediaType) {
    throw new QuoteValidationError(
      "INVALID_MEDIA_ATTACHMENT",
      `Image attachment "${attachment.name}" has an invalid or mismatched data URL.`,
    );
  }
  if (parsed.byteLength <= 0 || parsed.byteLength > MAX_IMAGE_ATTACHMENT_BYTES) {
    throw new QuoteValidationError(
      "INVALID_MEDIA_ATTACHMENT",
      `Image attachment "${attachment.name}" exceeds the allowed byte size.`,
    );
  }
  let bytes: Uint8Array;
  try {
    bytes = decodeBase64ToBytes(parsed.base64Data);
  } catch {
    throw new QuoteValidationError(
      "INVALID_MEDIA_ATTACHMENT",
      `Image attachment "${attachment.name}" could not be base64-decoded.`,
    );
  }
  const dims =
    parsed.mediaType === "image/png"
      ? parsePngDimensions(bytes)
      : parsed.mediaType === "image/jpeg"
        ? parseJpegDimensions(bytes)
        : parseWebpDimensions(bytes);
  if (
    !dims ||
    dims.width <= 0 ||
    dims.height <= 0 ||
    dims.width > MAX_IMAGE_DIMENSION ||
    dims.height > MAX_IMAGE_DIMENSION
  ) {
    throw new QuoteValidationError(
      "INVALID_MEDIA_ATTACHMENT",
      `Image attachment "${attachment.name}" has unreadable or oversized dimensions (max ${String(MAX_IMAGE_DIMENSION)}x${String(MAX_IMAGE_DIMENSION)}).`,
    );
  }
  return {
    width: dims.width,
    height: dims.height,
    mediaType: parsed.mediaType,
    byteLength: parsed.byteLength,
  };
}

export function computeImageVisionTokenUpperBound(width: number, height: number): number {
  const claudeBound = Math.ceil((width * height) / 750);
  const openAiTiles = Math.ceil(width / 512) * Math.ceil(height / 512);
  const openAiBound = 85 + 170 * openAiTiles;
  return Math.max(claudeBound, openAiBound, TOKENS_PER_IMAGE_UPPER_BOUND);
}

function resolveStrictPricedModel(model: string): ModelPricingRates {
  const trimmed = model.trim();
  if (!trimmed) {
    throw new QuoteValidationError("UNPRICED_MODEL", "Model identifier cannot be empty.");
  }
  const direct = ACTIVE_MODEL_PRICING_TABLE[trimmed] ?? LEGACY_MODEL_PRICING_TABLE[trimmed];
  if (direct) {
    return direct;
  }
  const lowered = trimmed.toLowerCase();
  for (const [key, rates] of Object.entries(MODEL_PRICING_TABLE)) {
    if (key.toLowerCase() === lowered) {
      return rates;
    }
  }
  throw new QuoteValidationError(
    "UNPRICED_MODEL",
    `Refusing to quote unpriced or unknown model "${trimmed}".`,
  );
}

function serializeWirePayloadText(
  systemPrompt: string,
  messages: readonly AgentMessage[],
): string {
  return JSON.stringify({
    system: systemPrompt,
    messages: messages.map((msg) => ({
      role: msg.role,
      content: msg.content,
    })),
  });
}

function collectWireAttachments(
  messages: readonly AgentMessage[],
  explicitAttachments?: readonly ImageAttachment[],
): readonly ImageAttachment[] {
  const collected: ImageAttachment[] = [];
  const messageRefCounts = new Map<ImageAttachment, number>();
  for (const msg of messages) {
    if (msg.attachments) {
      for (const att of msg.attachments) {
        collected.push(att);
        messageRefCounts.set(att, (messageRefCounts.get(att) ?? 0) + 1);
      }
    }
  }
  if (explicitAttachments) {
    for (const att of explicitAttachments) {
      const existingCount = messageRefCounts.get(att) ?? 0;
      if (existingCount > 0) {
        messageRefCounts.set(att, existingCount - 1);
      } else {
        collected.push(att);
      }
    }
  }
  return collected;
}

export function quoteWorstCaseTurn(input: QuoteWorstCaseTurnInput): WorstCaseTurnQuote {
  const candidates =
    input.candidateModels !== undefined
      ? [...input.candidateModels]
      : [...OPENROUTER_LANE_FALLBACK_MODELS[input.lane]];
  if (candidates.length === 0) {
    throw new QuoteValidationError(
      "UNPRICED_MODEL",
      "At least one priced candidate model is required for quoting.",
    );
  }

  let textInputUtf8Bytes = 0;
  if (typeof input.inputUtf8Bytes === "number") {
    if (!Number.isFinite(input.inputUtf8Bytes) || input.inputUtf8Bytes < 0) {
      throw new QuoteValidationError("INVALID_QUOTE_INPUT", "inputUtf8Bytes must be a non-negative finite number.");
    }
    textInputUtf8Bytes = Math.ceil(input.inputUtf8Bytes);
  } else if (typeof input.serializedWireText === "string") {
    textInputUtf8Bytes = measureUtf8ByteLength(input.serializedWireText);
  } else if (typeof input.inputChars === "number") {
    if (!Number.isFinite(input.inputChars) || input.inputChars < 0) {
      throw new QuoteValidationError("INVALID_QUOTE_INPUT", "inputChars must be a non-negative finite number.");
    }
    textInputUtf8Bytes = Math.ceil(input.inputChars * 3);
  }

  let quotedImageCount = 0;
  let imageInputTokens = 0;
  if (input.attachments !== undefined) {
    quotedImageCount = input.attachments.length;
    for (const attachment of input.attachments) {
      const dims = parseImageDimensions(attachment);
      imageInputTokens += computeImageVisionTokenUpperBound(dims.width, dims.height);
    }
  } else if (typeof input.imageCount === "number") {
    if (!Number.isFinite(input.imageCount) || input.imageCount < 0) {
      throw new QuoteValidationError("INVALID_QUOTE_INPUT", "imageCount must be a non-negative finite number.");
    }
    quotedImageCount = Math.floor(input.imageCount);
    imageInputTokens = quotedImageCount * TOKENS_PER_IMAGE_UPPER_BOUND;
  }

  const defaultMaxOutput = input.lane === "fast" ? 2048 : 16384;
  const maxOutputTokens =
    typeof input.maxOutputTokens === "number" && Number.isFinite(input.maxOutputTokens)
      ? Math.max(0, Math.floor(input.maxOutputTokens))
      : defaultMaxOutput;

  const quotedInputTokens =
    textInputUtf8Bytes + imageInputTokens + SYSTEM_OVERHEAD_TOKENS_UPPER_BOUND;

  let maxInputMicroUsdPerMillion = 0;
  let maxOutputMicroUsdPerMillion = 0;
  for (const model of candidates) {
    const rates = resolveStrictPricedModel(model);
    if (rates.inputMicroUsdPerMillion > maxInputMicroUsdPerMillion) {
      maxInputMicroUsdPerMillion = rates.inputMicroUsdPerMillion;
    }
    if (rates.outputMicroUsdPerMillion > maxOutputMicroUsdPerMillion) {
      maxOutputMicroUsdPerMillion = rates.outputMicroUsdPerMillion;
    }
  }

  const maxProviderMicroUsd = Math.ceil(
    (quotedInputTokens * maxInputMicroUsdPerMillion + maxOutputTokens * maxOutputMicroUsdPerMillion) /
      1_000_000,
  );
  const maxProviderCents = maxProviderMicroUsd <= 0 ? 0 : Math.ceil(maxProviderMicroUsd / 10_000);
  const maxMarkupCents = maxProviderCents <= 0 ? 0 : Math.ceil((maxProviderCents * 20) / 100);
  const maxTotalCredits = maxProviderCents + maxMarkupCents;

  return {
    lane: input.lane,
    candidateModels: candidates,
    textInputUtf8Bytes,
    quotedImageCount,
    imageInputTokens,
    quotedInputTokens,
    maxOutputTokens,
    maxInputMicroUsdPerMillion,
    maxOutputMicroUsdPerMillion,
    maxProviderMicroUsd,
    maxProviderCents,
    maxMarkupCents,
    maxTotalCredits,
    wireMaxPrice: {
      prompt: maxInputMicroUsdPerMillion / 1_000_000,
      completion: maxOutputMicroUsdPerMillion / 1_000_000,
    },
  };
}

export function quoteExactWirePayload(input: QuoteExactWirePayloadInput): WorstCaseTurnQuote {
  const serializedWireText = serializeWirePayloadText(input.systemPrompt, input.messages);
  const attachments = collectWireAttachments(input.messages, input.attachments);
  return quoteWorstCaseTurn({
    lane: input.lane,
    serializedWireText,
    attachments,
    ...(typeof input.maxOutputTokens === "number" ? { maxOutputTokens: input.maxOutputTokens } : {}),
    ...(input.candidateModels ? { candidateModels: input.candidateModels } : {}),
  });
}

export function clampMaxOutputTokensForBudget(input: ClampMaxOutputTokensInput): number {
  if (!Number.isFinite(input.availableCredits) || input.availableCredits <= 0) {
    return 0;
  }
  const desired = Number.isFinite(input.desiredMaxOutputTokens)
    ? Math.max(0, Math.floor(input.desiredMaxOutputTokens))
    : 0;
  if (desired === 0) {
    return 0;
  }
  const minTokens =
    typeof input.minOutputTokens === "number" && Number.isFinite(input.minOutputTokens)
      ? Math.max(1, Math.floor(input.minOutputTokens))
      : 1;
  if (desired < minTokens) {
    return 0;
  }

  const serializedWireText =
    typeof input.serializedWireText === "string"
      ? input.serializedWireText
      : typeof input.systemPrompt === "string" && input.messages !== undefined
        ? serializeWirePayloadText(input.systemPrompt, input.messages)
        : undefined;
  const resolvedAttachments =
    input.messages !== undefined
      ? collectWireAttachments(input.messages, input.attachments)
      : input.attachments;

  const baseInput: QuoteWorstCaseTurnInput = {
    lane: input.lane,
    ...(typeof input.inputUtf8Bytes === "number" ? { inputUtf8Bytes: input.inputUtf8Bytes } : {}),
    ...(serializedWireText !== undefined ? { serializedWireText } : {}),
    ...(typeof input.inputChars === "number" &&
    typeof input.inputUtf8Bytes !== "number" &&
    serializedWireText === undefined
      ? { inputChars: input.inputChars }
      : {}),
    ...(resolvedAttachments !== undefined ? { attachments: resolvedAttachments } : {}),
    ...(typeof input.imageCount === "number" && resolvedAttachments === undefined
      ? { imageCount: input.imageCount }
      : {}),
    ...(input.candidateModels ? { candidateModels: input.candidateModels } : {}),
  };

  if (
    quoteWorstCaseTurn({ ...baseInput, maxOutputTokens: desired }).maxTotalCredits <=
    input.availableCredits
  ) {
    return desired;
  }
  if (
    quoteWorstCaseTurn({ ...baseInput, maxOutputTokens: minTokens }).maxTotalCredits >
    input.availableCredits
  ) {
    return 0;
  }

  let low = minTokens;
  let high = desired;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const quote = quoteWorstCaseTurn({ ...baseInput, maxOutputTokens: mid });
    if (quote.maxTotalCredits <= input.availableCredits) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  return low;
}

export function calculateCostMicroUsd(input: {
  readonly model: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedTokens?: number;
  readonly reportedUsdCost?: number;
}): number {
  if (
    typeof input.reportedUsdCost === "number" &&
    Number.isFinite(input.reportedUsdCost) &&
    input.reportedUsdCost >= 0
  ) {
    if (input.reportedUsdCost === 0) {
      return 0;
    }
    return Math.max(1, Math.round(input.reportedUsdCost * 1_000_000));
  }
  const rates = lookupModelPricing(input.model);
  const safeInput = Math.max(0, input.inputTokens);
  const safeCached = Math.min(safeInput, Math.max(0, input.cachedTokens ?? 0));
  const uncachedInput = Math.max(0, safeInput - safeCached);
  const safeOutput = Math.max(0, input.outputTokens);

  const rawMicroUsd =
    (uncachedInput * rates.inputMicroUsdPerMillion) / 1_000_000 +
    (safeCached * rates.cachedInputMicroUsdPerMillion) / 1_000_000 +
    (safeOutput * rates.outputMicroUsdPerMillion) / 1_000_000;

  if (safeInput === 0 && safeOutput === 0) {
    return 0;
  }
  return Math.max(1, Math.round(rawMicroUsd));
}

export function isLaneAllowedForTier(lane: ModelLane, tier: SubscriptionTier): boolean {
  return TIER_DEFINITIONS[tier].allowedLanes.includes(lane);
}

export function resolveEffectiveLane(requested: ModelLane, tier: SubscriptionTier): ModelLane {
  if (isLaneAllowedForTier(requested, tier)) {
    return requested;
  }
  return "frontier_code";
}

export interface DetectedBuildIntent {
  readonly mode: "chat" | "build_app";
  readonly reason: string;
  readonly recommendedLane: ModelLane;
}

const BUILD_ACTION_PATTERN =
  /\b(build|create|generate|scaffold|make|code|develop|design|implement|ship|launch|add|update|fix|refactor|prototype)\b/i;

const BUILD_TARGET_PATTERN =
  /\b(app|application|dashboard|tracker|portal|cockpit|tool|website|site|page|form|planner|checklist|hub|kanban|crm|calendar|invoice|widget|ui|component|editor|timer|board|calculator|game|clone|studio|store|shop|blog|quiz|portfolio|generator|converter|gallery|todo|to-do)\b/i;

const WANTED_APP_PATTERN = new RegExp(
  String.raw`\b(?:want|need)\s+an?\s+(?:[\w-]+\s+){0,2}${BUILD_TARGET_PATTERN.source}`,
  "i",
);

const REMARK_PATTERN =
  /\?\s*$|^\s*(?:what|which|who|when|where|why|how|do|does|did|is|are|can|could|should|would|will)\b|\b(?:i|you|your|this|that|is|are|was|were|not|cannot|\w+n['’]t)\b/i;

const CASUAL_QUESTION_PATTERN =
  /^\s*(hi|hello|hey|thanks|thank you|what can you|how does|explain|help me understand|tell me about|why is)\b/i;

export function detectBuildIntent(
  messages: readonly AgentMessage[],
  hasExistingWorkspaceFiles = false,
): DetectedBuildIntent {
  const lastUserMessage = [...messages].reverse().find((msg) => msg.role === "user");
  const prompt = (lastUserMessage?.content ?? "").trim();
  const hasAttachments = (lastUserMessage?.attachments?.length ?? 0) > 0;

  if (hasAttachments) {
    return {
      mode: "build_app",
      reason: "Visual reference attached; routing to builder studio.",
      recommendedLane: "frontier_code",
    };
  }

  if (prompt.length === 0) {
    return {
      mode: "chat",
      reason: "Empty prompt defaults to conversational chat.",
      recommendedLane: "fast",
    };
  }

  if (hasExistingWorkspaceFiles && !CASUAL_QUESTION_PATTERN.test(prompt)) {
    return {
      mode: "build_app",
      reason: "Active workspace files present; routing to builder studio.",
      recommendedLane: "frontier_code",
    };
  }

  const hasAction = BUILD_ACTION_PATTERN.test(prompt);
  const hasTarget = BUILD_TARGET_PATTERN.test(prompt);

  if ((hasAction && hasTarget) || (hasAction && prompt.length > 60) || WANTED_APP_PATTERN.test(prompt)) {
    return {
      mode: "build_app",
      reason: "User requested building or modifying an interactive application.",
      recommendedLane: "frontier_code",
    };
  }

  if (CASUAL_QUESTION_PATTERN.test(prompt)) {
    return {
      mode: "chat",
      reason: "Conversational inquiry handled on fast lane.",
      recommendedLane: "fast",
    };
  }

  if (hasTarget && (prompt.length > 35 || !REMARK_PATTERN.test(prompt))) {
    return {
      mode: "build_app",
      reason: "Prompt describes an application concept suitable for Studio.",
      recommendedLane: "frontier_code",
    };
  }

  return {
    mode: "chat",
    reason: "General discussion kept in calm chat mode.",
    recommendedLane: "fast",
  };
}
