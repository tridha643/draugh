export function isOpaqueSandboxFrame(frame: HTMLIFrameElement): boolean {
  const sandbox = frame.getAttribute("sandbox");
  if (sandbox === null) return false;
  return !sandbox.toLowerCase().split(/\s+/).includes("allow-same-origin");
}

export function frameExpectedOrigin(frame: HTMLIFrameElement, configuredSandboxOrigin: string): string | null {
  const src = frame.getAttribute("src");
  if (!src) return frame.hasAttribute("srcdoc") ? "null" : null;
  const origin = URL.parse(src, typeof location !== "undefined" ? location.href : undefined)?.origin;
  if (origin === undefined || origin === "null") return null;
  return configuredSandboxOrigin !== "" && origin !== configuredSandboxOrigin ? null : origin;
}

export function isTrustedBridgeOrigin(origin: string, expectedSandboxOrigin: string, opaqueSandbox = false): boolean {
  if (origin === "") return false;
  if (expectedSandboxOrigin !== "" && origin === expectedSandboxOrigin) return true;
  return opaqueSandbox && origin === "null";
}

export function findSourceFrame(source: MessageEventSource | null, frames: Iterable<HTMLIFrameElement>): HTMLIFrameElement | null {
  if (source === null) return null;
  for (const frame of frames) if (frame.contentWindow === source) return frame;
  return null;
}

export function findTrustedSourceFrame(
  event: Pick<MessageEvent, "source" | "origin">,
  frames: Iterable<HTMLIFrameElement>,
  configuredSandboxOrigin: string,
): HTMLIFrameElement | null {
  const frame = findSourceFrame(event.source, frames);
  if (frame === null) return null;
  const expected = frameExpectedOrigin(frame, configuredSandboxOrigin);
  if (expected === null) return null;
  return isTrustedBridgeOrigin(event.origin, expected === "null" ? "" : expected, isOpaqueSandboxFrame(frame)) ? frame : null;
}

export const isTrustedBridgeEvent = (
  event: Pick<MessageEvent, "source" | "origin">,
  frame: HTMLIFrameElement | null,
  configuredSandboxOrigin: string,
): boolean => (frame === null ? false : findTrustedSourceFrame(event, [frame], configuredSandboxOrigin) !== null);
