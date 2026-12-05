import { type ReactNode, useState } from "react";
import { Check, Copy } from "lucide-react";
import { Button } from "@repo/ui";

export interface ChatMarkdownProps {
  readonly content: string;
}

type MarkdownBlock =
  | { readonly kind: "heading"; readonly level: 1 | 2 | 3; readonly text: string; readonly key: string }
  | { readonly kind: "code"; readonly language: string; readonly code: string; readonly key: string }
  | { readonly kind: "ul"; readonly items: readonly string[]; readonly key: string }
  | { readonly kind: "ol"; readonly items: readonly string[]; readonly key: string }
  | { readonly kind: "paragraph"; readonly text: string; readonly key: string };

function sanitizeHttpHref(raw: string): string | null {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

function renderInline(text: string, prefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern =
    /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|\[([^\]\n]+)\]\(([^)\s]+)\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null = pattern.exec(text);
  let tokenIndex = 0;

  while (match !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    const tokenKey = `${prefix}-t${tokenIndex}`;
    tokenIndex += 1;

    if (token.startsWith("`") && token.endsWith("`")) {
      nodes.push(
        <code
          key={tokenKey}
          className="rounded-sm border border-border bg-muted px-1 py-0.5 font-mono text-xs text-foreground"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith("**") && token.endsWith("**")) {
      nodes.push(
        <strong key={tokenKey} className="font-semibold text-foreground">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith("*") && token.endsWith("*")) {
      nodes.push(
        <em key={tokenKey} className="italic">
          {token.slice(1, -1)}
        </em>,
      );
    } else if (match[2] !== undefined && match[3] !== undefined) {
      const safeHref = sanitizeHttpHref(match[3]);
      if (safeHref) {
        nodes.push(
          <a
            key={tokenKey}
            href={safeHref}
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium text-primary underline underline-offset-2 hover:text-primary/80"
          >
            {match[2]}
          </a>,
        );
      } else {
        nodes.push(match[2]);
      }
    }

    lastIndex = match.index + token.length;
    match = pattern.exec(text);
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

function parseBlocks(markdown: string): readonly MarkdownBlock[] {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const blocks: MarkdownBlock[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index] ?? "";
    const trimmed = line.trim();

    if (trimmed.length === 0) {
      index += 1;
      continue;
    }

    if (trimmed.startsWith("```")) {
      const language = trimmed.slice(3).trim() || "text";
      const start = index;
      index += 1;
      const codeLines: string[] = [];
      while (index < lines.length && !(lines[index] ?? "").trim().startsWith("```")) {
        codeLines.push(lines[index] ?? "");
        index += 1;
      }
      if (index < lines.length) index += 1;
      blocks.push({ kind: "code", language, code: codeLines.join("\n"), key: `code-${start}` });
      continue;
    }

    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (headingMatch?.[1] && headingMatch[2]) {
      const level = headingMatch[1].length as 1 | 2 | 3;
      blocks.push({ kind: "heading", level, text: headingMatch[2], key: `h-${index}` });
      index += 1;
      continue;
    }

    if (/^[-*]\s+/.test(trimmed)) {
      const start = index;
      const items: string[] = [];
      while (index < lines.length && /^[-*]\s+/.test((lines[index] ?? "").trim())) {
        items.push((lines[index] ?? "").trim().replace(/^[-*]\s+/, ""));
        index += 1;
      }
      blocks.push({ kind: "ul", items, key: `ul-${start}` });
      continue;
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      const start = index;
      const items: string[] = [];
      while (index < lines.length && /^\d+\.\s+/.test((lines[index] ?? "").trim())) {
        items.push((lines[index] ?? "").trim().replace(/^\d+\.\s+/, ""));
        index += 1;
      }
      blocks.push({ kind: "ol", items, key: `ol-${start}` });
      continue;
    }

    const start = index;
    const paraLines: string[] = [];
    while (
      index < lines.length &&
      (lines[index] ?? "").trim().length > 0 &&
      !(lines[index] ?? "").trim().startsWith("```") &&
      !/^#{1,3}\s+/.test((lines[index] ?? "").trim()) &&
      !/^[-*]\s+/.test((lines[index] ?? "").trim()) &&
      !/^\d+\.\s+/.test((lines[index] ?? "").trim())
    ) {
      paraLines.push(lines[index] ?? "");
      index += 1;
    }
    blocks.push({ kind: "paragraph", text: paraLines.join(" "), key: `p-${start}` });
  }

  return blocks;
}

function CodeBlockCard({ language, code }: { readonly language: string; readonly code: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard
        .writeText(code)
        .then(() => setCopied(true))
        .catch(() => undefined);
    }
  };

  return (
    <div className="overflow-hidden rounded-lg border border-border bg-muted/60">
      <div className="flex items-center justify-between border-b border-border bg-muted px-3 py-1.5">
        <span className="font-mono text-xs text-muted-foreground">{language}</span>
        <Button
          variant="ghost"
          size="sm"
          aria-label={`Copy ${language} code block`}
          onClick={handleCopy}
          onBlur={() => setCopied(false)}
          className="h-6 px-2 text-xs"
        >
          {copied ? (
            <>
              <Check className="size-3 text-ok" aria-hidden="true" />
              <span>Copied</span>
            </>
          ) : (
            <>
              <Copy className="size-3" aria-hidden="true" />
              <span>Copy</span>
            </>
          )}
        </Button>
      </div>
      <pre className="overflow-x-auto p-3 font-mono text-xs leading-relaxed text-foreground">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function ChatMarkdown({ content }: ChatMarkdownProps) {
  const blocks = parseBlocks(content);

  return (
    <div className="flex flex-col gap-2 text-sm leading-relaxed text-foreground">
      {blocks.map((block) => {
        if (block.kind === "code") {
          return <CodeBlockCard key={block.key} language={block.language} code={block.code} />;
        }
        if (block.kind === "heading") {
          const className =
            block.level === 1
              ? "text-base font-semibold tracking-tight text-foreground"
              : block.level === 2
                ? "text-sm font-semibold text-foreground"
                : "text-xs font-semibold tracking-wide text-muted-foreground uppercase";
          return (
            <p key={block.key} className={className}>
              {renderInline(block.text, block.key)}
            </p>
          );
        }
        if (block.kind === "ul") {
          return (
            <ul key={block.key} className="flex list-disc flex-col gap-1 pl-5">
              {block.items.map((item) => (
                <li key={`${block.key}:${item}`}>{renderInline(item, `${block.key}:${item}`)}</li>
              ))}
            </ul>
          );
        }
        if (block.kind === "ol") {
          return (
            <ol key={block.key} className="flex list-decimal flex-col gap-1 pl-5">
              {block.items.map((item) => (
                <li key={`${block.key}:${item}`}>{renderInline(item, `${block.key}:${item}`)}</li>
              ))}
            </ol>
          );
        }
        return (
          <p key={block.key} className="break-words">
            {renderInline(block.text, block.key)}
          </p>
        );
      })}
    </div>
  );
}
