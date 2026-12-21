/** Leave compound node shapes such as [(database)] and [[subroutine]] intact. */
const FLOW_LABEL = /"[^"]*"|(?<!\[)\[(?![(/\\])[^[\]]+\]|(?<![{@])\{[^{}]+\}|\|[^|]+\|/g;

const quoteLabel = (token: string): string => {
  const text = token.slice(1, -1);
  if (token.startsWith('"') || text.trimStart().startsWith('"') || !/[()@"|]/.test(text)) return token;
  return `${token[0]}"${text.replaceAll('"', "#quot;")}"${token.at(-1)}`;
};

const flowLine = (line: string): string =>
  /^\s*(?:%%|(?:classDef|class|style|linkStyle|click|accTitle|accDescr)\b)/i.test(line)
    ? line
    : line.replace(FLOW_LABEL, quoteLabel);

const MESSAGE = /^(?:note\s+(?:over|(?:left|right) of)\s+[^:;]+|[\w.]+\s*--?(?:>>?|x|\))[-+]?\s*[\w.]+\s*):/i;
const STATEMENT =
  /^(?:participant|actor|create|destroy|activate|deactivate|note|loop|alt|else|opt|par|and|critical|option|break|rect|box|end|autonumber|title|link|links|properties|details|accTitle|accDescr)\b|^%%|^#|[-=][>x)]/i;

const prose = (text: string) => text !== "" && !STATEMENT.test(text);

/** An entity already owns its semicolon. A separator before another statement still ends the message. */
const escapeSeparators = (line: string): string =>
  line.replace(/#\w+;|;(?=([^;]*))/g, (token: string, next: string | undefined) =>
    next !== undefined && prose(next.trim()) ? "#59;" : token,
  );

const sequenceLines = (lines: string[]): string[] => {
  const result: string[] = [];
  let indent = Infinity;
  for (const line of lines) {
    const text = line.trimStart();
    const depth = line.length - text.length;
    if (depth > indent && prose(text)) {
      result[result.length - 1] += `<br/>${escapeSeparators(text)}`;
      continue;
    }
    const message = MESSAGE.test(text);
    indent = message ? depth : Infinity;
    result.push(message ? escapeSeparators(line) : line);
  }
  return result;
};

/** Only called after Pele rejects the original fence. Never guess missing delimiters or rename nodes. */
export const repairMermaidLabels = (source: string) => {
  const lines = source.split("\n");
  const header = lines.find((line) => !/^\s*(?:%%|$)/.test(line))?.trim();
  if (header === "sequenceDiagram") {
    return { code: sequenceLines(lines).join("\n"), message: "Rendered after escaping sequence message or note text." };
  }
  if (header && /^(?:flowchart|graph)\b/.test(header)) {
    return { code: lines.map(flowLine).join("\n"), message: "Rendered after quoting flowchart labels." };
  }
  return null;
};
