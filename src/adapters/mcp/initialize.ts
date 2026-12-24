import { Option, Schema } from "effect";
import { EVENTS_EXTENSION } from "./events.ts";
import { SERVER_INSTRUCTIONS } from "./tools.ts";

export const MCP_PROTOCOL_VERSION = "2025-06-18";
const SUPPORTED_PROTOCOL_VERSIONS: ReadonlyArray<string> = [MCP_PROTOCOL_VERSION, "2025-03-26", "2024-11-05"];

const InitializeParamsSchema = Schema.Struct({ protocolVersion: Schema.optional(Schema.String) });

const decodeInitParams = Schema.decodeUnknownOption(InitializeParamsSchema);

type ExtensionSettings = Readonly<Record<string, Readonly<Record<string, never>>>>;

export interface InitializeResult {
  readonly protocolVersion: string;
  readonly capabilities: {
    readonly tools: { readonly listChanged: false };
    readonly extensions: ExtensionSettings;
    readonly experimental: ExtensionSettings;
  };
  readonly serverInfo: { readonly name: string; readonly title: string; readonly version: string };
  readonly instructions: string;
}

export const EVENTS_SETTINGS = { [EVENTS_EXTENSION]: {} } satisfies ExtensionSettings;

export const SERVER_INFO = { name: "desk", title: "Draugh", version: "1.0.0" };

const makeInitResult = (protocolVersion: string): InitializeResult => ({
  protocolVersion,
  capabilities: { tools: { listChanged: false }, extensions: EVENTS_SETTINGS, experimental: EVENTS_SETTINGS },
  serverInfo: SERVER_INFO,
  instructions: SERVER_INSTRUCTIONS,
});

const DEFAULT_INIT_RESULT_JSON: string = JSON.stringify(makeInitResult(MCP_PROTOCOL_VERSION));

const INIT_RESULTS_JSON = new Map<string, string>(
  SUPPORTED_PROTOCOL_VERSIONS.map((version) => [version, JSON.stringify(makeInitResult(version))]),
);

export const initializeResultJson = (params: unknown): string => {
  const requested = Option.getOrUndefined(decodeInitParams(params))?.protocolVersion;
  return INIT_RESULTS_JSON.get(requested ?? MCP_PROTOCOL_VERSION) ?? DEFAULT_INIT_RESULT_JSON;
};
