import { type CopySurface, playCopySweep } from "./copySweep";

async function write(text: string | Promise<string>): Promise<boolean> {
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
        void blob.catch(() => undefined);
        await Promise.all([blob, clipboard.write([new Item({ "text/plain": blob })])]);
        return true;
      } catch {}
    }
    await clipboard.writeText(await text);
    return true;
  } catch {
    return false;
  }
}

export async function writeClipboard(text: string | Promise<string>, surface: CopySurface): Promise<boolean> {
  const ok = await write(text);
  if (ok && surface) playCopySweep(surface);
  return ok;
}
