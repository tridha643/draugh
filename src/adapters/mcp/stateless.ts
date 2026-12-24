import { Option, Schema } from "effect";
import { SERVER_INFO } from "./initialize.ts";
import { type JsonRpcId, type JsonRpcRequest, parseLine, decodeJsonRpcRequest, wrapOkJson } from "./json-rpc.ts";

export const STATELESS_VERSION = "2026-07-28";

const VERSION_KEY = "io.modelcontextprotocol/protocolVersion";
const CAPABILITIES_KEY = "io.modelcontextprotocol/clientCapabilities";

export const STATELESS_STAMP = {
  resultType: "complete",
  _meta: { "io.modelcontextprotocol/serverInfo": SERVER_INFO },
} as const;

const STAMP_HEAD = JSON.stringify(STATELESS_STAMP).slice(0, -1);

export const wrapStatelessJson = (id: JsonRpcId, resultJson: string): string =>
  wrapOkJson(id, `${STAMP_HEAD},${resultJson.slice(1)}`);

export type McpHeaders = Readonly<Record<string, string | ReadonlyArray<string> | undefined>>;

interface Refusal {
  readonly status: 400 | 404;
  readonly error: {
    readonly code: number;
    readonly message: string;
    readonly data?: Readonly<Record<string, unknown>>;
  };
}

const decodeMeta = Schema.decodeUnknownOption(
  Schema.Struct({ _meta: Schema.Struct({ [VERSION_KEY]: Schema.String, [CAPABILITIES_KEY]: Schema.Unknown }) }),
);
const decodeVersion = Schema.decodeUnknownOption(
  Schema.Struct({ _meta: Schema.Struct({ [VERSION_KEY]: Schema.String }) }),
);
const decodeName = Schema.decodeUnknownOption(Schema.Struct({ name: Schema.String }));

const versionOf = ({ params }: JsonRpcRequest): string | null =>
  Option.getOrNull(Option.map(decodeVersion(params), ({ _meta }) => _meta[VERSION_KEY]));

const nameOf = ({ params }: JsonRpcRequest): string | null =>
  Option.getOrNull(Option.map(decodeName(params), ({ name }) => name));

export const isStateless = (request: JsonRpcRequest, headers?: McpHeaders): boolean =>
  versionOf(request) !== null || headers?.["mcp-protocol-version"] === STATELESS_VERSION;

const decodeHeader = (value: string): string => {
  const encoded = /^=\?base64\?(.*)\?=$/.exec(value)?.[1];
  return encoded === undefined ? value : Buffer.from(encoded, "base64").toString("utf8");
};

const encodeHeader = (value: string): string => `=?base64?${Buffer.from(value, "utf8").toString("base64")}?=`;

const requiredHeaders = (request: JsonRpcRequest, version: string, encodeName = (name: string) => name) => {
  const name = nameOf(request);
  return {
    "mcp-protocol-version": version,
    "mcp-method": request.method,
    ...(name === null ? {} : { "mcp-name": encodeName(name) }),
  };
};

const wrongHeader = (request: JsonRpcRequest, version: string, headers: McpHeaders): string | undefined =>
  Object.entries(requiredHeaders(request, version)).find(
    ([header, value]) =>
      ![headers[header] ?? []]
        .flat()
        .map((sent) => decodeHeader(sent))
        .includes(value),
  )?.[0];

const refuse = (status: Refusal["status"], error: Refusal["error"]): Refusal => ({ status, error });

export const refusalOf = (
  request: JsonRpcRequest,
  headers: McpHeaders | undefined,
  methods: ReadonlySet<string>,
): Refusal | null => {
  const requested = versionOf(request);
  if (requested !== null) {
    const wrong = headers && wrongHeader(request, requested, headers);
    if (wrong !== undefined)
      return refuse(400, { code: -32020, message: `Header mismatch: ${wrong} is missing or differs from the body` });
    if (requested !== STATELESS_VERSION) {
      const data = { supported: [STATELESS_VERSION], requested };
      return refuse(400, { code: -32022, message: "Unsupported protocol version", data });
    }
  }
  if (Option.isNone(decodeMeta(request.params)))
    return refuse(400, { code: -32602, message: `params._meta needs ${VERSION_KEY} and ${CAPABILITIES_KEY}` });
  if (!methods.has(request.method))
    return refuse(404, { code: -32601, message: `Method not found: ${request.method}` });
  return null;
};

export const statelessHeaders = (line: string): Readonly<Record<string, string>> => {
  const request = Option.getOrNull(Option.flatMap(parseLine(line), decodeJsonRpcRequest));
  const version = request && versionOf(request);
  return request === null || version === null ? {} : requiredHeaders(request, version, encodeHeader);
};
