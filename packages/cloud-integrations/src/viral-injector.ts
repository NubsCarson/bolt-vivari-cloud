import type {
  ChatFileAction,
  ViralGrowthConfig,
  ViralInjectionResult,
  ViralOgAccent,
} from "@repo/contracts";
import { detectFrameworkFromFiles } from "./framework.ts";

interface OgAccentPalette {
  readonly bgStart: string;
  readonly bgEnd: string;
  readonly glow: string;
  readonly accent: string;
  readonly accentSoft: string;
  readonly badgeText: string;
}

const OG_ACCENT_PALETTES: Readonly<Record<ViralOgAccent, OgAccentPalette>> = {
  cobalt: {
    bgStart: "#090d1a",
    bgEnd: "#111b36",
    glow: "#3b82f6",
    accent: "#60a5fa",
    accentSoft: "#1d4ed8",
    badgeText: "#dbeafe",
  },
  emerald: {
    bgStart: "#071411",
    bgEnd: "#0d261f",
    glow: "#10b981",
    accent: "#34d399",
    accentSoft: "#047857",
    badgeText: "#d1fae5",
  },
  amber: {
    bgStart: "#171006",
    bgEnd: "#2a1b08",
    glow: "#f59e0b",
    accent: "#fbbf24",
    accentSoft: "#b45309",
    badgeText: "#fef3c7",
  },
  violet: {
    bgStart: "#110a1f",
    bgEnd: "#20123a",
    glow: "#8b5cf6",
    accent: "#a78bfa",
    accentSoft: "#6d28d9",
    badgeText: "#ede9fe",
  },
  slate: {
    bgStart: "#0b0f17",
    bgEnd: "#182132",
    glow: "#64748b",
    accent: "#94a3b8",
    accentSoft: "#334155",
    badgeText: "#e2e8f0",
  },
};

const OG_HEAD_START = "<!-- vivari-viral-og:start -->";
const OG_HEAD_END = "<!-- vivari-viral-og:end -->";
const BADGE_BODY_START = "<!-- vivari-viral-badge:start -->";
const BADGE_BODY_END = "<!-- vivari-viral-badge:end -->";

function escapeXml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function escapeHtmlAttr(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function wrapTextLines(text: string, maxCharsPerLine: number, maxLines: number): readonly string[] {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (!cleaned) {
    return [""];
  }
  const words = cleaned.split(" ");
  const lines: string[] = [];
  let current = "";

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= maxCharsPerLine) {
      current = candidate;
      continue;
    }
    if (current) {
      lines.push(current);
      if (lines.length === maxLines) {
        const lastIdx = lines.length - 1;
        const last = lines[lastIdx] ?? "";
        lines[lastIdx] =
          last.length > maxCharsPerLine - 1
            ? `${last.slice(0, maxCharsPerLine - 1)}…`
            : `${last}…`;
        return lines;
      }
      current = word.slice(0, maxCharsPerLine);
    } else {
      lines.push(`${word.slice(0, Math.max(1, maxCharsPerLine - 1))}…`);
      if (lines.length === maxLines) {
        return lines;
      }
    }
  }
  if (current) {
    lines.push(current);
  }
  return lines.slice(0, maxLines);
}

function normalizeOrigin(appOrigin?: string): string {
  if (!appOrigin || !appOrigin.trim()) {
    return "";
  }
  return appOrigin.trim().replace(/\/+$/, "");
}

function buildPublicPaths(cfg: ViralGrowthConfig): {
  readonly ogImagePath: string;
  readonly referralPath: string;
  readonly ogImageUrl: string;
  readonly referralUrl: string;
} {
  const encodedWs = encodeURIComponent(cfg.workspaceId);
  const encodedRef = encodeURIComponent(cfg.referralCode.trim() || "vivari");
  const ogImagePath = `/api/growth/og/${encodedWs}.svg`;
  const referralPath = `/api/growth/ref/${encodedWs}?src=badge&ref=${encodedRef}`;
  const origin = normalizeOrigin(cfg.appOrigin);
  return {
    ogImagePath,
    referralPath,
    ogImageUrl: origin ? `${origin}${ogImagePath}` : ogImagePath,
    referralUrl: origin ? `${origin}${referralPath}` : referralPath,
  };
}

export function renderViralOgCardSvg(cfg: ViralGrowthConfig): string {
  const palette = OG_ACCENT_PALETTES[cfg.ogAccent] ?? OG_ACCENT_PALETTES.cobalt;
  const titleLines = wrapTextLines(cfg.ogTitle || "Untitled App", 26, 2);
  const taglineLines = wrapTextLines(
    cfg.ogTagline || "Shipped live from prompt to revenue on Vivari Cloud",
    54,
    2,
  );
  const badgeText = cfg.metricBadge?.trim() || (cfg.networkOptIn ? "Live on Vivari Network" : "Live Preview");
  const footerText = cfg.attributionEnabled
    ? "Built with Vivari Cloud · Join the Network"
    : "Built with Vivari Cloud";
  const refLabel = cfg.referralCode.trim() ? `ref/${cfg.referralCode.trim()}` : "vivari.cloud";
  const titleSvg = titleLines
    .map(
      (line, index) =>
        `<text x="84" y="${String(258 + index * 74)}" fill="#f8fafc" font-family="Inter, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif" font-size="60" font-weight="700" letter-spacing="-1.2">${escapeXml(line)}</text>`,
    )
    .join("");
  const taglineStartY = titleLines.length > 1 ? 392 : 334;
  const taglineSvg = taglineLines
    .map(
      (line, index) =>
        `<text x="84" y="${String(taglineStartY + index * 38)}" fill="#cbd5e1" font-family="Inter, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif" font-size="28" font-weight="400">${escapeXml(line)}</text>`,
    )
    .join("");
  const badgeWidth = Math.min(540, Math.max(180, badgeText.length * 13 + 52));

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630" role="img" aria-label="${escapeXml(cfg.ogTitle || "Vivari Cloud App")}">`,
    "<defs>",
    `<linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">`,
    `<stop offset="0%" stop-color="${palette.bgStart}"/>`,
    `<stop offset="100%" stop-color="${palette.bgEnd}"/>`,
    "</linearGradient>",
    `<radialGradient id="glow" cx="84%" cy="18%" r="58%">`,
    `<stop offset="0%" stop-color="${palette.glow}" stop-opacity="0.34"/>`,
    `<stop offset="100%" stop-color="${palette.glow}" stop-opacity="0"/>`,
    "</radialGradient>",
    "</defs>",
    '<rect width="1200" height="630" fill="url(#bg)"/>',
    '<rect width="1200" height="630" fill="url(#glow)"/>',
    '<rect x="44" y="44" width="1112" height="542" rx="28" fill="none" stroke="#ffffff" stroke-opacity="0.12" stroke-width="2"/>',
    `<rect x="84" y="96" width="${String(badgeWidth)}" height="46" rx="23" fill="${palette.accentSoft}" fill-opacity="0.45" stroke="${palette.accent}" stroke-opacity="0.55" stroke-width="1.5"/>`,
    `<circle cx="110" cy="119" r="6" fill="${palette.accent}"/>`,
    `<text x="128" y="127" fill="${palette.badgeText}" font-family="Inter, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif" font-size="20" font-weight="600">${escapeXml(badgeText)}</text>`,
    titleSvg,
    taglineSvg,
    '<line x1="84" y1="504" x2="1116" y2="504" stroke="#ffffff" stroke-opacity="0.12" stroke-width="1.5"/>',
    `<circle cx="96" cy="542" r="8" fill="${palette.accent}"/>`,
    `<text x="116" y="549" fill="#e2e8f0" font-family="Inter, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif" font-size="22" font-weight="600">${escapeXml(footerText)}</text>`,
    `<text x="1116" y="549" text-anchor="end" fill="${palette.accent}" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="20" font-weight="500">${escapeXml(refLabel)}</text>`,
    "</svg>",
  ].join("");
}

function replaceOrInsertBlock(
  source: string,
  startMarker: string,
  endMarker: string,
  block: string,
  anchorPattern: RegExp,
  fallbackAppend: boolean,
): string {
  const startIdx = source.indexOf(startMarker);
  const endIdx = source.indexOf(endMarker);
  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    const before = source.slice(0, startIdx).replace(/[ \t]*$/, "");
    const after = source.slice(endIdx + endMarker.length);
    return block ? `${before}${block}${after}` : `${before}${after.replace(/^\r?\n/, "")}`;
  }
  if (!block) {
    return source;
  }
  const match = anchorPattern.exec(source);
  if (match && match.index !== undefined) {
    return `${source.slice(0, match.index)}${block}\n${source.slice(match.index)}`;
  }
  return fallbackAppend ? `${source}\n${block}\n` : `${block}\n${source}`;
}

function buildHtmlOgBlock(cfg: ViralGrowthConfig, ogImageUrl: string): string {
  const title = escapeHtmlAttr(cfg.ogTitle || "Vivari Cloud App");
  const description = escapeHtmlAttr(
    cfg.ogTagline || "Built and launched with Vivari Cloud",
  );
  const image = escapeHtmlAttr(ogImageUrl);
  return [
    OG_HEAD_START,
    `    <meta property="og:type" content="website" />`,
    `    <meta property="og:title" content="${title}" />`,
    `    <meta property="og:description" content="${description}" />`,
    `    <meta property="og:image" content="${image}" />`,
    `    <meta property="og:image:width" content="1200" />`,
    `    <meta property="og:image:height" content="630" />`,
    `    <meta name="twitter:card" content="summary_large_image" />`,
    `    <meta name="twitter:title" content="${title}" />`,
    `    <meta name="twitter:description" content="${description}" />`,
    `    <meta name="twitter:image" content="${image}" />`,
    `    ${OG_HEAD_END}`,
  ].join("\n");
}

function buildHtmlBadgeBlock(cfg: ViralGrowthConfig, referralUrl: string): string {
  if (!cfg.attributionEnabled) {
    return "";
  }
  const href = escapeHtmlAttr(referralUrl);
  return [
    BADGE_BODY_START,
    `    <a data-vivari-network-badge="true" href="${href}" target="_blank" rel="noopener noreferrer" style="position:fixed;right:16px;bottom:16px;z-index:2147483000;display:inline-flex;align-items:center;gap:8px;padding:8px 14px;border-radius:9999px;background:rgba(15,23,42,0.92);color:#f8fafc;border:1px solid rgba(148,163,184,0.32);font:600 12px/1.2 Inter,-apple-system,BlinkMacSystemFont,sans-serif;text-decoration:none;box-shadow:0 8px 24px rgba(15,23,42,0.24);backdrop-filter:blur(8px);">Built with Vivari Cloud · Join the Network</a>`,
    `    ${BADGE_BODY_END}`,
  ].join("\n");
}

function buildNextMetadataModule(cfg: ViralGrowthConfig, ogImageUrl: string): string {
  const title = JSON.stringify(cfg.ogTitle || "Vivari Cloud App");
  const description = JSON.stringify(
    cfg.ogTagline || "Built and launched with Vivari Cloud",
  );
  const image = JSON.stringify(ogImageUrl);
  return [
    `export const VIVARI_VIRAL_METADATA = {`,
    `  title: ${title},`,
    `  description: ${description},`,
    `  openGraph: {`,
    `    type: "website",`,
    `    title: ${title},`,
    `    description: ${description},`,
    `    images: [`,
    `      {`,
    `        url: ${image},`,
    `        width: 1200,`,
    `        height: 630,`,
    `        alt: ${title},`,
    `      },`,
    `    ],`,
    `  },`,
    `  twitter: {`,
    `    card: "summary_large_image",`,
    `    title: ${title},`,
    `    description: ${description},`,
    `    images: [${image}],`,
    `  },`,
    `} as const;`,
    "",
  ].join("\n");
}

function buildNextBadgeComponent(cfg: ViralGrowthConfig, referralUrl: string): string {
  if (!cfg.attributionEnabled) {
    return [
      "export function VivariNetworkBadge() {",
      "  return null;",
      "}",
      "",
    ].join("\n");
  }
  const href = JSON.stringify(referralUrl);
  return [
    "export function VivariNetworkBadge() {",
    "  return (",
    "    <a",
    '      data-vivari-network-badge="true"',
    `      href={${href}}`,
    '      target="_blank"',
    '      rel="noopener noreferrer"',
    "      style={{",
    '        position: "fixed",',
    '        right: "16px",',
    '        bottom: "16px",',
    "        zIndex: 2147483000,",
    '        display: "inline-flex",',
    '        alignItems: "center",',
    '        gap: "8px",',
    '        padding: "8px 14px",',
    '        borderRadius: "9999px",',
    '        background: "rgba(15, 23, 42, 0.92)",',
    '        color: "#f8fafc",',
    '        border: "1px solid rgba(148, 163, 184, 0.32)",',
    '        fontSize: "12px",',
    "        fontWeight: 600,",
    '        textDecoration: "none",',
    '        boxShadow: "0 8px 24px rgba(15, 23, 42, 0.24)",',
    "      }}",
    "    >",
    "      Built with Vivari Cloud · Join the Network",
    "    </a>",
    "  );",
    "}",
    "",
  ].join("\n");
}

function findNextLayoutPath(files: Readonly<Record<string, string>>): {
  readonly layoutPath: string;
  readonly usesSrcDir: boolean;
} {
  const candidates = [
    "src/app/layout.tsx",
    "app/layout.tsx",
    "src/app/layout.jsx",
    "app/layout.jsx",
  ];
  for (const candidate of candidates) {
    if (Object.hasOwn(files, candidate)) {
      return { layoutPath: candidate, usesSrcDir: candidate.startsWith("src/") };
    }
  }
  const usesSrcDir = Object.keys(files).some((key) => key.startsWith("src/app/"));
  return {
    layoutPath: usesSrcDir ? "src/app/layout.tsx" : "app/layout.tsx",
    usesSrcDir,
  };
}

function patchNextLayoutSource(
  rawSource: string | undefined,
  cfg: ViralGrowthConfig,
  metadataImportPath: string,
  badgeImportPath: string,
): string {
  const baseSource =
    rawSource ??
    [
      'import type { ReactNode } from "react";',
      "",
      "export default function RootLayout({ children }: { readonly children: ReactNode }) {",
      "  return (",
      '    <html lang="en">',
      "      <body>{children}</body>",
      "    </html>",
      "  );",
      "}",
      "",
    ].join("\n");

  let nextSource = baseSource;
  const metaImportLine = `import { VIVARI_VIRAL_METADATA } from "${metadataImportPath}";`;
  if (!nextSource.includes("VIVARI_VIRAL_METADATA")) {
    nextSource = `${metaImportLine}\n${nextSource}`;
  }
  const badgeImportLine = `import { VivariNetworkBadge } from "${badgeImportPath}";`;
  if (cfg.attributionEnabled && !nextSource.includes("VivariNetworkBadge")) {
    nextSource = `${badgeImportLine}\n${nextSource}`;
  }
  if (!cfg.attributionEnabled) {
    nextSource = nextSource
      .replace(/^import \{ VivariNetworkBadge \} from "[^"]+";\r?\n?/m, "")
      .replace(/[ \t]*<VivariNetworkBadge \/>\r?\n?/g, "");
  }

  const metadataExport = "export const metadata = VIVARI_VIRAL_METADATA;";
  if (!/export const metadata\b/.test(nextSource)) {
    nextSource = nextSource.replace(
      /(export default function\b)/,
      `${metadataExport}\n\n$1`,
    );
  } else if (!nextSource.includes("export const metadata = VIVARI_VIRAL_METADATA;")) {
    nextSource = nextSource.replace(
      /export const metadata(?:\s*:\s*[^=]+)?\s*=\s*\{[\s\S]*?\};/,
      metadataExport,
    );
  }

  if (cfg.attributionEnabled && !nextSource.includes("<VivariNetworkBadge />")) {
    if (nextSource.includes("</body>")) {
      nextSource = nextSource.replace("</body>", "        <VivariNetworkBadge />\n      </body>");
    }
  }

  return nextSource;
}

export function injectViralGrowthAssets(
  files: Readonly<Record<string, string>>,
  cfg: ViralGrowthConfig,
): ViralInjectionResult {
  const detected = detectFrameworkFromFiles(files);
  const ogCardSvg = renderViralOgCardSvg(cfg);
  const paths = buildPublicPaths(cfg);
  const nextFiles: Record<string, string> = { ...files };
  const touchedPaths = new Set<string>();

  nextFiles["public/og-card.svg"] = ogCardSvg;
  touchedPaths.add("public/og-card.svg");

  if (detected.framework === "nextjs") {
    const { layoutPath, usesSrcDir } = findNextLayoutPath(files);
    const prefix = usesSrcDir ? "src/" : "";
    const metadataFile = `${prefix}lib/vivari-viral-metadata.ts`;
    const badgeFile = `${prefix}components/VivariNetworkBadge.tsx`;
    nextFiles[metadataFile] = buildNextMetadataModule(cfg, paths.ogImageUrl);
    nextFiles[badgeFile] = buildNextBadgeComponent(cfg, paths.referralUrl);
    nextFiles[layoutPath] = patchNextLayoutSource(
      files[layoutPath],
      cfg,
      "../lib/vivari-viral-metadata",
      "../components/VivariNetworkBadge",
    );
    touchedPaths.add(metadataFile);
    touchedPaths.add(badgeFile);
    touchedPaths.add(layoutPath);
  } else {
    const htmlPath = "index.html";
    const baseHtml =
      files[htmlPath] ??
      [
        "<!doctype html>",
        '<html lang="en">',
        "  <head>",
        '    <meta charset="UTF-8" />',
        '    <meta name="viewport" content="width=device-width, initial-scale=1.0" />',
        `    <title>${escapeXml(cfg.ogTitle || "Vivari Cloud App")}</title>`,
        "  </head>",
        "  <body>",
        '    <div id="root"></div>',
        "  </body>",
        "</html>",
        "",
      ].join("\n");

    const ogBlock = buildHtmlOgBlock(cfg, paths.ogImageUrl);
    const badgeBlock = buildHtmlBadgeBlock(cfg, paths.referralUrl);
    let updatedHtml = replaceOrInsertBlock(
      baseHtml,
      OG_HEAD_START,
      OG_HEAD_END,
      ogBlock,
      /<\/head>/i,
      false,
    );
    updatedHtml = replaceOrInsertBlock(
      updatedHtml,
      BADGE_BODY_START,
      BADGE_BODY_END,
      badgeBlock,
      /<\/body>/i,
      true,
    );
    nextFiles[htmlPath] = updatedHtml;
    touchedPaths.add(htmlPath);
  }

  const fileOps: ChatFileAction[] = [...touchedPaths]
    .sort((left, right) => left.localeCompare(right))
    .map((filePath) => ({
      op: "write",
      path: filePath,
      content: nextFiles[filePath] ?? "",
    }));

  return {
    framework: detected.framework,
    ogCardSvg,
    ogImagePath: paths.ogImagePath,
    referralPath: paths.referralPath,
    updatedFiles: nextFiles,
    fileOps,
  };
}
