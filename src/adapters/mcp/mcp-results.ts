import type { ContentBlock, ToolOutput } from "./tool-output.ts";
import type { McpTool } from "./tool-definition.ts";
import type { InitializeResult } from "./initialize.ts";

export interface ToolCallResult {
  readonly content: ReadonlyArray<ContentBlock>;
  readonly structuredContent?: ToolOutput["structured"];
  readonly isError?: true;
}

export interface ToolListEntry {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: McpTool["inputSchema"];
  readonly annotations: McpTool["annotations"];
  readonly _meta?: { readonly ui: { readonly visibility: ReadonlyArray<"app"> } };
}

export type McpResult =
  | InitializeResult
  | Readonly<Record<string, unknown>>
  | ToolCallResult
  | { readonly tools: ReadonlyArray<ToolListEntry> }
  | Readonly<Record<string, never>>;
