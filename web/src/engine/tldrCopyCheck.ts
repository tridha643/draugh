export const TLDR_COPY_TAG = /<div\s+data-tldraw(?=[\s=>])/i;

export function isTldrCopy(text: string): boolean {
  return TLDR_COPY_TAG.test(text) || (text.trimStart().startsWith("{") && text.includes('"application/tldraw"') && /"kind"\s*:\s*"content"/.test(text));
}
