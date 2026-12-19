/** Types for the standalone JavaScript Pi extension, so the test suite imports it without `allowJs`. */

export interface DraughConfig {
  readonly baseUrl: string;
  readonly token: string;
  readonly exeDevToken: string;
  readonly board: string;
}

export type PiToolContent =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "image"; readonly data: string; readonly mimeType: string };

export interface PiToolResult {
  readonly content: ReadonlyArray<PiToolContent>;
  readonly details: { readonly activeBoard: string; readonly result?: unknown };
}

export interface PiContext {
  readonly cwd: string;
  readonly ui: {
    readonly setStatus: (key: string, value: string) => void;
    readonly notify: (message: string, level: string) => void;
  };
  readonly sessionManager: { readonly getBranch: () => ReadonlyArray<unknown> };
}

export interface PiTool {
  readonly name: string;
  readonly label: string;
  readonly description: string;
  readonly promptSnippet: string;
  readonly promptGuidelines?: ReadonlyArray<string>;
  readonly executionMode?: "sequential" | undefined;
  readonly parameters: {
    readonly type: "object";
    readonly properties: Readonly<Record<string, unknown>>;
    readonly required: ReadonlyArray<string>;
  };
  readonly execute: (
    toolCallId: string,
    params: Readonly<Record<string, unknown>>,
    signal: AbortSignal | undefined,
    onUpdate: undefined,
    ctx: PiContext,
  ) => Promise<PiToolResult>;
}

export interface PiCommand {
  readonly description: string;
  readonly handler: (args: string, ctx: PiContext) => Promise<void>;
}

export interface PiApi {
  readonly on: (event: string, handler: (event: unknown, ctx: PiContext) => void) => void;
  readonly registerCommand: (name: string, command: PiCommand) => void;
  readonly registerTool: (tool: PiTool) => void;
}

export function draughConfig(env: Readonly<Record<string, string | undefined>>): DraughConfig;
export function localPath(cwd: string, path: string): string;
export function assetContentType(file: string): string;
export function feedbackSummary(feedback: unknown): string;
export default function draughExtension(pi: PiApi, env?: Readonly<Record<string, string | undefined>>): void;
