import {
  ALLOWED_IMAGE_ATTACHMENT_MEDIA_TYPES,
  MAX_CHAT_IMAGE_ATTACHMENTS,
  MAX_IMAGE_ATTACHMENT_BYTES,
  type AgentMessage,
  type ImageAttachment,
  type ImageAttachmentMediaType,
} from "@repo/contracts";

export interface ParsedImageDataUrl {
  readonly mediaType: ImageAttachmentMediaType;
  readonly base64Data: string;
  readonly byteLength: number;
}

export type OpenAiContentPart =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "image_url"; readonly image_url: { readonly url: string } };

export type AnthropicContentBlock =
  | { readonly type: "text"; readonly text: string }
  | {
      readonly type: "image";
      readonly source: {
        readonly type: "base64";
        readonly media_type: ImageAttachmentMediaType;
        readonly data: string;
      };
    };

export type GeminiContentPart =
  | { readonly text: string }
  | {
      readonly inlineData: {
        readonly mimeType: ImageAttachmentMediaType;
        readonly data: string;
      };
    };

const DATA_URL_PATTERN = /^data:([^;]+);base64,([A-Za-z0-9+/=\s]+)$/;
const ALLOWED_MEDIA_SET = new Set<string>(ALLOWED_IMAGE_ATTACHMENT_MEDIA_TYPES);

export function parseImageDataUrl(dataUrl: string): ParsedImageDataUrl | null {
  const match = DATA_URL_PATTERN.exec(dataUrl.trim());
  if (!match) {
    return null;
  }
  const rawMediaType = (match[1] ?? "").toLowerCase();
  if (!ALLOWED_MEDIA_SET.has(rawMediaType)) {
    return null;
  }
  const compact = (match[2] ?? "").replace(/\s+/g, "");
  if (compact.length === 0 || compact.length % 4 !== 0) {
    return null;
  }
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(compact)) {
    return null;
  }
  const padding = compact.endsWith("==") ? 2 : compact.endsWith("=") ? 1 : 0;
  const byteLength = Math.floor((compact.length * 3) / 4) - padding;
  if (byteLength <= 0) {
    return null;
  }
  return {
    mediaType: rawMediaType as ImageAttachmentMediaType,
    base64Data: compact,
    byteLength,
  };
}

export function validateImageAttachments(
  attachments: readonly ImageAttachment[],
): { readonly ok: true } | { readonly ok: false; readonly message: string } {
  if (attachments.length > MAX_CHAT_IMAGE_ATTACHMENTS) {
    return {
      ok: false,
      message: `At most ${String(MAX_CHAT_IMAGE_ATTACHMENTS)} image attachments are allowed per turn.`,
    };
  }
  for (const attachment of attachments) {
    if (!ALLOWED_MEDIA_SET.has(attachment.mediaType)) {
      return {
        ok: false,
        message: `Unsupported image media type: ${attachment.mediaType}. Allowed: image/png, image/jpeg, image/webp.`,
      };
    }
    const parsed = parseImageDataUrl(attachment.dataUrl);
    if (!parsed) {
      return {
        ok: false,
        message: `Attachment "${attachment.name}" must be a base64 data URL for PNG, JPEG, or WebP.`,
      };
    }
    if (parsed.mediaType !== attachment.mediaType) {
      return {
        ok: false,
        message: `Attachment "${attachment.name}" mediaType (${attachment.mediaType}) does not match data URL (${parsed.mediaType}).`,
      };
    }
    if (parsed.byteLength > MAX_IMAGE_ATTACHMENT_BYTES) {
      return {
        ok: false,
        message: `Attachment "${attachment.name}" exceeds the 2 MB image limit.`,
      };
    }
  }
  return { ok: true };
}

export function toOpenAiMessageContent(
  msg: AgentMessage,
): string | readonly OpenAiContentPart[] {
  if (!msg.attachments || msg.attachments.length === 0) {
    return msg.content;
  }
  const parts: OpenAiContentPart[] = [{ type: "text", text: msg.content }];
  for (const attachment of msg.attachments) {
    const parsed = parseImageDataUrl(attachment.dataUrl);
    if (!parsed) {
      continue;
    }
    parts.push({
      type: "image_url",
      image_url: {
        url: `data:${parsed.mediaType};base64,${parsed.base64Data}`,
      },
    });
  }
  return parts.length > 1 ? parts : msg.content;
}

export function toAnthropicMessageContent(
  msg: AgentMessage,
): string | readonly AnthropicContentBlock[] {
  if (!msg.attachments || msg.attachments.length === 0) {
    return msg.content;
  }
  const blocks: AnthropicContentBlock[] = [{ type: "text", text: msg.content }];
  for (const attachment of msg.attachments) {
    const parsed = parseImageDataUrl(attachment.dataUrl);
    if (!parsed) {
      continue;
    }
    blocks.push({
      type: "image",
      source: {
        type: "base64",
        media_type: parsed.mediaType,
        data: parsed.base64Data,
      },
    });
  }
  return blocks.length > 1 ? blocks : msg.content;
}

export function toGeminiParts(msg: AgentMessage): readonly GeminiContentPart[] {
  const parts: GeminiContentPart[] = [{ text: msg.content }];
  if (!msg.attachments || msg.attachments.length === 0) {
    return parts;
  }
  for (const attachment of msg.attachments) {
    const parsed = parseImageDataUrl(attachment.dataUrl);
    if (!parsed) {
      continue;
    }
    parts.push({
      inlineData: {
        mimeType: parsed.mediaType,
        data: parsed.base64Data,
      },
    });
  }
  return parts;
}
