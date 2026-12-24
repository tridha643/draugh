const TOKENS = /"(?:[^"\\]|\\.)*"|<<|>>|\s*\|->|\b(?:TRUE|FALSE|Null|Undefined)\b|[^]/g;
const WORDS = { TRUE: "true", FALSE: "false", Null: "null", Undefined: "undefined", "<<": "[", ">>": "]", "|->": ":" };
const NESTING = { "[": 1, "{": 1, "(": 1, "<<": 1, "]": -1, "}": -1, ")": -1, ">>": -1 };

/** Rewrites a TLA+ value the way TypeScript writes it, leaving quoted text alone. */
export const readableValue = (value) =>
  value.replace(TOKENS, (token) => WORDS[token.trim()] ?? { "[": "{ ", "]": " }" }[token] ?? token);

/** Splits text on its top-level commas. */
function topLevelParts(text) {
  const parts = [""];
  let depth = 0;
  for (const token of text.match(TOKENS) ?? []) {
    depth += NESTING[token] ?? 0;
    if (token === "," && depth === 0) parts.push("");
    else parts[parts.length - 1] += token;
  }
  return parts.map((part) => part.trim()).filter(Boolean);
}

/** Returns the top-level fields of a TLA+ record, or null for any other value. */
export const recordFields = (value) =>
  /^\[\w+ \|->/.test(value)
    ? new Map(topLevelParts(value.slice(1, -1)).map((field) => field.split(/ \|-> ([^]*)/, 2)))
    : null;

/** Returns the items of a TLA+ sequence, or null for any other value. */
export const listItems = (value) => (/^<<[^]*>>$/.test(value) ? topLevelParts(value.slice(2, -2)) : null);
