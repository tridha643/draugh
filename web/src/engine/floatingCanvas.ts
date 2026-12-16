import { paletteTarget } from "../host";

interface PictureInPicture {
  readonly window: Window | null;
  requestWindow(options: { width: number; height: number }): Promise<Window>;
}

/** Keep the original editor mounted. A second live view owns its own animation loop and input. */
export async function floatCanvas(boardId: string, notify: (message: string) => void): Promise<void> {
  if (paletteTarget() !== document.documentElement || window.top !== window) {
    notify("Open the standalone board to float the canvas");
    return;
  }
  const url = new URL(location.href);
  url.searchParams.set("board", boardId);
  const pip = (window as Window & { documentPictureInPicture?: PictureInPicture }).documentPictureInPicture;
  if (!pip) {
    const popup = window.open(url.href, "_blank", "popup,width=760,height=560");
    if (!popup) notify("Allow pop-ups to open a separate canvas");
    else notify("Opened a separate window. This browser can’t keep it on top.");
    return;
  }
  try {
    const existing = pip.window;
    if (existing && !existing.closed) {
      const frame = existing.document.querySelector("iframe");
      if (frame && frame.src !== url.href) frame.src = url.href;
      existing.focus();
      return;
    }
    const floating = await pip.requestWindow({ width: 760, height: 560 });
    const doc = floating.document;
    doc.title = "Draugh";
    const frame = doc.createElement("iframe");
    frame.title = "Floating canvas";
    frame.src = url.href;
    frame.style.cssText = "position:fixed;inset:0;width:100%;height:100%;border:0";
    doc.body.append(frame);
  } catch {
    notify("Couldn’t open a floating canvas. Check this site’s picture-in-picture permission.");
  }
}

/** HTML drags from other tabs often carry an image URL instead of a File. Never insert the source HTML. */
export function droppedImageUrl(transfer: DataTransfer): string | null {
  const markup = transfer.getData("text/html");
  const template = document.createElement("template");
  template.innerHTML = markup;
  const src = template.content.querySelector("img")?.getAttribute("src");
  const uri = transfer.getData("text/uri-list").split(/\r?\n/).find((line) => line && !line.startsWith("#"));
  const url = URL.parse(src || uri || "");
  if (url?.protocol !== "https:" || url.username || url.password) return null;
  return src || /\.(?:png|jpe?g|gif|webp|avif|svg)$/i.test(url.pathname) ? url.href : null;
}
