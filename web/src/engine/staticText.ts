import { parse, serializeOuter, type DefaultTreeAdapterTypes as Tree } from "parse5";
import { escapeHtml } from "../../../src/domain/html-escape";
import type { MarkElement } from "../types";
import { SERVER_ELEMENT_CAPS } from "./elementCaps";

const TEXT_TAG = /^(?:h[1-6]|p|span|div|li|dt|dd|a|button|label|strong|em|b|i|small|th|td|caption|figcaption|blockquote)$/;

function dynamic(node: Tree.Element): boolean {
  return node.tagName === "script" || node.tagName === "template" ||
    node.attrs.some(({ name }) => name.startsWith("on") || name === "contenteditable");
}

// why: the sandbox can forge any selector, so only the stored source can identify a replacement span.
function uniqueText(source: string, text: string) {
  const pending = parse(source, { sourceCodeLocationInfo: true }).childNodes;
  const matches: Tree.TextNode[] = [];
  while (pending.length) {
    const node = pending.pop()!;
    if ("tagName" in node) {
      if (dynamic(node)) return null;
      node.childNodes.forEach((child) => pending.push(child));
    } else if ("value" in node && node.value.replace(/\s+/g, " ").trim() === text) {
      matches.push(node);
    }
  }
  return matches.length === 1 ? matches[0] : null;
}

function matchesPick(node: Tree.Element, pick: MarkElement): boolean {
  return node.namespaceURI === "http://www.w3.org/1999/xhtml" && node.childNodes.length === 1 &&
    node.tagName === pick.tag && TEXT_TAG.test(node.tagName) && serializeOuter(node) === pick.outerHtmlSnippet;
}

function pickedText(source: string, pick: MarkElement) {
  if (!pick.textSnippet || pick.textSnippet.length >= SERVER_ELEMENT_CAPS.textSnippet ||
    pick.outerHtmlSnippet.length >= SERVER_ELEMENT_CAPS.outerHtmlSnippet) return null;
  const text = uniqueText(source, pick.textSnippet);
  const node = text?.parentNode;
  if (!node || !("tagName" in node) || !matchesPick(node, pick)) return null;
  return { text, location: node.sourceCodeLocation };
}

export function staticTextTarget(source: string, pick: MarkElement) {
  const match = pickedText(source, pick);
  if (!match) return null;
  const { text, location } = match;
  if (!location?.startTag || !location.endTag) return null;
  const { startTag, endTag } = location;
  const original = source.slice(startTag.startOffset, endTag.endOffset);
  if (source.indexOf(original) !== source.lastIndexOf(original)) return null;
  if (text.sourceCodeLocation?.startOffset !== startTag.endOffset ||
    text.sourceCodeLocation.endOffset !== endTag.startOffset) return null;
  const before = source.slice(startTag.startOffset, startTag.endOffset);
  const after = source.slice(endTag.startOffset, endTag.endOffset);
  return {
    text: text.value,
    replace(value: string) {
      const newText = before + escapeHtml(value) + after;
      if (!value.trim() || value === text.value || value.includes("\0") || source.includes(newText)) return null;
      return { oldText: original, newText };
    },
  };
}
