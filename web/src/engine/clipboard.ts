/**
 * Writes `text` to the clipboard; true on success. A promise of text is claimed synchronously as a
 * `ClipboardItem`, because Safari ties clipboard permission to the click and the click is spent by the time
 * a fetch resolves. Browsers that reject a promise-valued item fall back to awaiting the text.
 */
export async function writeClipboard(text: string | Promise<string>): Promise<boolean> {
  const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard;
  if (!clipboard) return false;
  try {
    if (typeof text === "string") {
      await clipboard.writeText(text);
      return true;
    }
    const Item = globalThis.ClipboardItem;
    if (Item && typeof clipboard.write === "function") {
      try {
        const blob = text.then((t) => new Blob([t], { type: "text/plain" }));
        // Some implementations reject or ignore the item without consuming its promise.
        void blob.catch(() => undefined);
        await Promise.all([blob, clipboard.write([new Item({ "text/plain": blob })])]);
        return true;
      } catch {
        // Older Chromium rejects a promise-valued ClipboardItem; awaiting the same promise below still works.
      }
    }
    await clipboard.writeText(await text);
    return true;
  } catch {
    return false;
  }
}
