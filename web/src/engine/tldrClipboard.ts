import { MAX_CANVAS_FRAMES, MAX_CANVAS_SHAPES } from "../../../src/domain/limits";
import { isObj, type Loose } from "./loose";

const MAX_UNITS = 2 * 1024 * 1024;
const MAX_ENTRIES = 256 * 1024;
const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function invalid(): never {
  throw Error("Invalid tldraw selection");
}

/** lz-string's base64 format. Check growth during decoding, before joining the output. */
function unpack(input: string): string {
  let cursor = 0, word = 0, mask = 0;
  function read(width: number) {
    let result = 0;
    for (let i = 0; i < width; i++) {
      if (!mask) {
        if (cursor >= input.length) invalid();
        word = alphabet.indexOf(input[cursor++]!);
        if (word < 0) invalid();
        mask = 32;
      }
      if (word & mask) result |= 1 << i;
      mask >>= 1;
    }
    return result;
  }

  const literal = (code: number) => String.fromCharCode(read(code ? 16 : 8));
  const first = read(2);
  if (first > 1) invalid();
  let previous = literal(first);
  const dictionary = ["", "", "", previous];
  const output = [previous];
  let length = 1, width = 3;
  function add(entry: string) {
    if (dictionary.length >= MAX_ENTRIES) throw Error("tldraw selection is too large");
    if (dictionary.push(entry) === 1 << width) width++;
  }
  for (;;) {
    const code = read(width);
    if (code === 2) return output.join("");
    if (code > dictionary.length) invalid();
    const entry = code < 2 ? literal(code) : dictionary[code] ?? previous + previous[0];
    length += entry.length;
    if (length > MAX_UNITS) throw Error("tldraw selection is too large");
    if (code < 2) add(entry);
    add(previous + entry[0]);
    output.push(entry);
    previous = entry;
  }
}

const wrapper = /<div\s+data-tldraw(?=[\s=>])/i;

export function isTldrCopy(text: string): boolean {
  return wrapper.test(text) || (text.trimStart().startsWith("{") && text.includes('"application/tldraw"') && /"kind"\s*:\s*"content"/.test(text));
}

export function clipboardRecords(text: string): Loose[] {
  if (text.length > MAX_UNITS) throw Error("tldraw selection is too large");
  const tag = wrapper.exec(text);
  let payload = text.trim();
  if (tag) {
    const start = text.indexOf(">", tag.index);
    const end = text.lastIndexOf("</div>");
    if (start < 0 || end <= start) invalid();
    payload = text.slice(start + 1, end).trim();
  }
  const envelope: unknown = JSON.parse(payload.startsWith("{") ? payload : unpack(payload));
  if (!isObj(envelope) || envelope.type !== "application/tldraw" ||
    (envelope.kind !== "content" && (!tag || envelope.kind !== undefined))) invalid();
  let content = envelope.data;
  if (envelope.version === 3) {
    if (!isObj(content) || typeof content.otherCompressed !== "string") invalid();
    content = JSON.parse(unpack(content.otherCompressed));
  } else if (envelope.version !== undefined && envelope.version !== 1 && envelope.version !== 2) invalid();
  if (!isObj(content) || !Array.isArray(content.shapes)) invalid();
  const { shapes, bindings = [] } = content;
  if (!Array.isArray(bindings) || shapes.length > MAX_CANVAS_SHAPES + MAX_CANVAS_FRAMES ||
    bindings.length > 2 * MAX_CANVAS_SHAPES) throw Error("Invalid or oversized tldraw selection");
  if (!shapes.every(isObj) || !bindings.every(isObj)) invalid();

  // A copied root can still point to a page or group outside the selection.
  const ids = new Set(shapes.map((shape) => shape.id));
  const page = { id: "page:clipboard", typeName: "page" };
  if (ids.has(page.id)) invalid();
  return [
    page,
    ...shapes.map((s) => ({ ...s, typeName: "shape", parentId: ids.has(s.parentId) ? s.parentId : page.id })),
    ...bindings.map((b) => ({ ...b, typeName: "binding" })),
  ];
}
