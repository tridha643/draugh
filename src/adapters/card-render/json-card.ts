import { Option, Schema } from "effect";
import { escapeHtml } from "../../domain/html-escape.ts";

type Json = Schema.Json;
type JsonContainer = Schema.JsonArray | Schema.JsonObject;

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json));

// why: a hostile body nested deeper would overflow the stack.
const MAX_JSON_DEPTH = 48;
const OPEN_JSON_DEPTH = 2;

const isJsonArray = (value: Json): value is Schema.JsonArray => Array.isArray(value);
const isJsonContainer = (value: Json): value is JsonContainer => value !== null && typeof value === "object";
const isJsonString = (value: Json): value is string => typeof value === "string";

const jsonEntries = (value: JsonContainer): ReadonlyArray<readonly [string, Json]> =>
  isJsonArray(value) ? value.map((item, i) => [String(i), item] as const) : Object.entries(value);

const primitiveType = (value: Json): string => {
  if (value === null) return "null";
  if (isJsonString(value)) return "string";
  return value === true || value === false ? "boolean" : "number";
};

const jsonLeaf = (value: Json, type: string): string =>
  `<span class="desk-json__v desk-json__v--${type}">${escapeHtml(JSON.stringify(value))}</span>`;

const countLabel = (value: JsonContainer): string => {
  const count = jsonEntries(value).length;
  return `${count} ${isJsonArray(value) ? "item" : "key"}${count === 1 ? "" : "s"}`;
};

const braces = (value: JsonContainer): readonly [string, string] => (isJsonArray(value) ? ["[", "]"] : ["{", "}"]);

const jsonLabel = (key: string, parent: JsonContainer): string => {
  if (isJsonArray(parent)) return `<span class="desk-json__i">${key}</span>`;
  return `<span class="desk-json__k">${escapeHtml(JSON.stringify(key))}</span><span class="desk-json__p">: </span>`;
};

function jsonNode(value: Json, label: string, depth: number): string {
  if (!isJsonContainer(value))
    return `<div class="desk-json__row">${label}${jsonLeaf(value, primitiveType(value))}</div>`;
  if (depth === MAX_JSON_DEPTH) return `<div class="desk-json__row">${label}${jsonLeaf(value, "deep")}</div>`;
  const [open, close] = braces(value);
  const entries = jsonEntries(value);
  if (entries.length === 0)
    return `<div class="desk-json__row">${label}<span class="desk-json__p">${open}${close}</span></div>`;
  const children = entries.map(([key, child]) => jsonNode(child, jsonLabel(key, value), depth + 1)).join("");
  const summary = `<summary>${label}<span class="desk-json__p">${open}</span><span class="desk-json__count">${countLabel(value)}</span><span class="desk-json__p desk-json__shut">${close}</span></summary>`;
  return `<details class="desk-json__node"${depth < OPEN_JSON_DEPTH ? " open" : ""}>${summary}<div class="desk-json__children">${children}</div><span class="desk-json__p">${close}</span></details>`;
}

const jsonSummary = (value: Json): string =>
  isJsonContainer(value) ? `${isJsonArray(value) ? "array" : "object"} · ${countLabel(value)}` : primitiveType(value);

const JSON_TOGGLE_JS = `(() => {for (const button of document.querySelectorAll("[data-json-toggle]")) {button.addEventListener("click", () => {const open = button.dataset.jsonToggle === "expand";for (const node of document.querySelectorAll("details.desk-json__node")) node.open = open;});}})();`;

const jsonToolbar = (summary: string): string =>
  `<header class="desk-json__bar"><span class="desk-json__summary">${escapeHtml(summary)}</span><span class="desk-json__actions"><button type="button" data-json-toggle="expand">Expand all</button><button type="button" data-json-toggle="collapse">Collapse all</button></span></header>`;

export const renderJsonCard = (content: string): string =>
  Option.match(decodeJson(content), {
    onNone: () =>
      `<section class="desk-json"><p class="desk-json__invalid">Not valid JSON; showing the raw text.</p><pre class="desk-json__raw">${escapeHtml(content)}</pre></section>`,
    onSome: (value) =>
      `<section class="desk-json">${jsonToolbar(jsonSummary(value))}<div class="desk-json__tree">${jsonNode(value, "", 0)}</div><script>${JSON_TOGGLE_JS}</script></section>`,
  });
