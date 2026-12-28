import { describe, expect, test } from "vitest";
import { syntaxStyleFor } from "../src/editor.ts";

const DARK_PANEL = "#0e0e0e";

function luminance(hex: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => {
    const channel = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [dark = 0, light = 0] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (light + 0.05) / (dark + 0.05);
}

// spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
describe("code editor colors", () => {
  test("every syntax color can be read on the dark editor, and the light editor keeps its own", () => {
    const dark = syntaxStyleFor("dark").specs.flatMap((spec) => (typeof spec.color === "string" ? [spec.color] : []));
    const light = syntaxStyleFor("light").specs.flatMap((spec) => (typeof spec.color === "string" ? [spec.color] : []));
    expect(dark).toHaveLength(light.length);
    expect(dark.length).toBeGreaterThan(10);
    for (const color of dark) {
      expect(color).toMatch(/^#[0-9a-f]{6}$/);
      expect([color, contrast(color, DARK_PANEL) >= 4.5]).toEqual([color, true]);
    }
    expect(light).toContain("#00f");
  });
});
