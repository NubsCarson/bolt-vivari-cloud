export interface VivariFileNode {
  readonly path: string;
  readonly name: string;
  readonly kind: "file" | "directory";
  readonly size?: number;
  readonly children?: readonly VivariFileNode[];
}

export interface VivariPreviewState {
  readonly port: number;
  readonly baseUrl: string;
  readonly ready: boolean;
  readonly crashed: boolean;
  readonly reloadNonce: number;
  readonly lastError: string | null;
}

export interface VivariPreviewCheckResult {
  readonly passed: boolean;
  readonly visibleTextLength: number;
  readonly matchedExpectedText: boolean;
  readonly errors: readonly string[];
  readonly hasViteOverlay: boolean;
  readonly checkedAt: number;
}

export interface VivariTerminalChunk {
  readonly stream: "stdout" | "stderr" | "system";
  readonly data: string;
  readonly timestamp: number;
}

export type VivariRuntimeStatus = "idle" | "booting" | "ready" | "error";

export interface VivariSelectedElement {
  readonly tagName: string;
  readonly id: string;
  readonly className: string;
  readonly selector: string;
  readonly textSnippet: string;
  readonly outerHtmlSnippet: string;
}

export type VivariBrowserLogLevel = "warn" | "error" | "network";

export interface VivariBrowserLogEntry {
  readonly id: string;
  readonly level: VivariBrowserLogLevel;
  readonly message: string;
  readonly timestamp: number;
  readonly url?: string;
  readonly status?: number;
}

export type VivariPreviewBridgeMessage =
  | { readonly type: "BOLT_PREVIEW_READY"; readonly url: string }
  | { readonly type: "BOLT_PREVIEW_ERROR"; readonly message: string; readonly stack?: string }
  | {
      readonly type: "BOLT_PREVIEW_CONSOLE";
      readonly level: VivariBrowserLogLevel;
      readonly message: string;
      readonly timestamp?: number;
      readonly url?: string;
      readonly status?: number;
    }
  | { readonly type: "BOLT_PREVIEW_CHECK"; readonly requestId: string; readonly expectedText?: string }
  | {
      readonly type: "BOLT_PREVIEW_CHECK_RESULT";
      readonly requestId: string;
      readonly result: VivariPreviewCheckResult;
    }
  | { readonly type: "BOLT_PREVIEW_THEME"; readonly theme: "light" | "dark" }
  | { readonly type: "BOLT_INSPECTOR_MODE"; readonly enabled: boolean }
  | { readonly type: "BOLT_ELEMENT_SELECTED"; readonly element: VivariSelectedElement }
  | { readonly type: "BOLT_INSPECTOR_CANCELLED" };
