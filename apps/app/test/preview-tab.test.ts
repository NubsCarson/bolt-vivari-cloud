import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { buildPreviewTabUrl } from "../src/lib/preview-tab.ts";

const WEBKIT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)";
const PREVIEW = "https://preview.vibecel.dev/preview/5173/list?q=a%20b&_vv_window=w1#top";
const IN_SAFARI = "/full-preview#/preview/5173/list?q=a%20b&_vv_window=w1#top";

interface ToldEvent {
  readonly origin: string;
  readonly source: unknown;
  readonly data: unknown;
}

function openTab(address: string) {
  const html = fs.readFileSync(path.resolve(import.meta.dirname, "../public/full-preview/index.html"), "utf8");
  const contentWindow = {};
  const frame = { hidden: true, src: "", contentWindow };
  const lost = { hidden: true };
  const document = { title: "Preview", getElementById: (id: string) => (id === "app" ? frame : lost) };
  let listen = (_event: ToldEvent) => undefined as void;
  vm.runInNewContext(/<script>([\s\S]*)<\/script>/.exec(html)?.[1] ?? "", {
    location: new URL(address),
    document,
    addEventListener: (_type: string, listener: typeof listen) => void (listen = listener),
  });
  return { frame, lost, document, tell: (event: ToldEvent) => listen(event) };
}

// spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
describe("opening the preview in a new tab", () => {
  it.for([
    ["Safari", `${WEBKIT} Version/27.0 Safari/605.1.15`, IN_SAFARI],
    ["Chrome on an iPhone", `${WEBKIT} CriOS/159.0.0.0 Mobile/15E148 Safari/604.1`, IN_SAFARI],
    ["Chrome", `${WEBKIT} Chrome/159.0.0.0 Safari/537.36`, PREVIEW],
    ["Firefox", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:160.0) Gecko/20100101 Firefox/160.0", PREVIEW],
  ] as const)("%s gets an address that finds the project", ([, userAgent, address]) => {
    expect(buildPreviewTabUrl(PREVIEW, userAgent)).toBe(address);
  });

  it("the page for Safari shows the same address of the app, and takes over its title", () => {
    const tab = openTab(new URL(IN_SAFARI, "https://vibecel.dev").href);
    expect(tab.frame).toMatchObject({ hidden: false, src: PREVIEW });
    const title = { source: "vv-title", title: "Dice" };
    tab.tell({ origin: "https://evil.example", source: tab.frame.contentWindow, data: title });
    expect(tab.document.title).toBe("Preview");
    tab.tell({ origin: "https://preview.vibecel.dev", source: tab.frame.contentWindow, data: title });
    expect(tab.document.title).toBe("Dice");
    expect(openTab(`http://localhost:5173${IN_SAFARI}`).frame.src).toMatch(/^http:\/\/bolt-preview\.localhost:5173\/preview\/5173\//);
  });

  it.for(["", "#", "#https://evil.example/preview/1/", "#//evil.example/preview/1/", "#@evil.example/preview/1/", "#/api/x", "#javascript:alert(1)"])(
    "the page never shows any other address: %s",
    (hash) => {
      const tab = openTab(`https://vibecel.dev/full-preview${hash}`);
      expect([tab.frame.src, tab.frame.hidden, tab.lost.hidden]).toEqual(["", true, false]);
    },
  );
});
