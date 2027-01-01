import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MAX_PROMPT_CHARS,
  PROMPT_MUTE_MS,
  cleanPrompt,
  isPromptMuted,
  mutePrompts,
  promptConfirmText,
  promptNoteText,
  type PromptMutes,
} from "./cardPrompts";
import { externalHref, isSafeHref, isSafeMediaUrl, openExternalLink, openLinkConfirmText } from "./safeLinks";
import {
  findSourceFrame,
  findTrustedSourceFrame,
  frameExpectedOrigin,
  isOpaqueSandboxFrame,
  isTrustedBridgeEvent,
  isTrustedBridgeOrigin,
} from "./frameTrust";
import { parseBridgeMessage, runBridgeMessage, sendCardAsset } from "./bridge";
import { isForwardedShortcut } from "./forwardedInput";

describe("sendPrompt bridge messages", () => {
  it("parses desk:send-prompt into a cleaned, capped prompt", () => {
    expect(parseBridgeMessage({ type: "desk:send-prompt", text: "  Go deeper\u0000 on B\n\tnext\u007f  " })).toEqual({ kind: "prompt", text: "Go deeper on B\n\tnext" });
    const long = parseBridgeMessage({ type: "desk:send-prompt", text: "x".repeat(MAX_PROMPT_CHARS + 50) });
    expect(long).toEqual({ kind: "prompt", text: "x".repeat(MAX_PROMPT_CHARS) });
    expect(MAX_PROMPT_CHARS).toBe(4000);
  });

  it("drops empty, non-string, and wrongly typed prompts", () => {
    expect(parseBridgeMessage({ type: "desk:send-prompt", text: " \u0000\n " })).toBeNull();
    expect(parseBridgeMessage({ type: "desk:send-prompt", text: 42 })).toBeNull();
    expect(parseBridgeMessage({ type: "desk:send-prompt" })).toBeNull();
    expect(parseBridgeMessage({ type: "send-prompt", text: "hi" })).toBeNull();
    expect(cleanPrompt("\r\nkeep\ttabs\r\n")).toBe("keep\ttabs");
  });

  it("labels a confirmed prompt with its card so the agent can tell a script wrote it", () => {
    expect(promptNoteText("Pricing", "Go deeper on B")).toBe("Prompt from card “Pricing” (sendPrompt, confirmed by the human):\nGo deeper on B");
    const confirm = promptConfirmText("Pricing", "Go deeper on B");
    expect(confirm).toContain("Card “Pricing” wants to send this prompt to the agent:\n\nGo deeper on B\n\n");
    expect(confirm).toContain("mutes this card's prompts for 30s");
  });

  it("mutes one card's prompts for PROMPT_MUTE_MS after a decline", () => {
    const mutes: PromptMutes = new Map();
    expect(isPromptMuted(mutes, "a", 1000)).toBe(false);
    mutePrompts(mutes, "a", 1000);
    expect(isPromptMuted(mutes, "a", 1000)).toBe(true);
    expect(isPromptMuted(mutes, "a", 1000 + PROMPT_MUTE_MS - 1)).toBe(true);
    expect(isPromptMuted(mutes, "a", 1000 + PROMPT_MUTE_MS)).toBe(false);
    expect(isPromptMuted(mutes, "b", 1000)).toBe(false);
  });
});

describe("openLink bridge messages", () => {
  afterEach(() => vi.unstubAllGlobals());

  const stubWindow = (answer: boolean) => {
    const confirms: string[] = [];
    const opened: unknown[][] = [];
    vi.stubGlobal("window", {
      confirm: (text: string) => {
        confirms.push(text);
        return answer;
      },
      open: (...args: unknown[]) => void opened.push(args),
    });
    return { confirms, opened };
  };

  it("accepts only http(s) links and opens the parser-normalized href", () => {
    expect(parseBridgeMessage({ type: "desk:open", href: "https://example.com/a b" })).toEqual({ kind: "open", href: "https://example.com/a%20b" });
    expect(parseBridgeMessage({ type: "openLink", url: "HTTP://Example.com" })).toEqual({ kind: "open", href: "http://example.com/" });
    for (const href of ["javascript:alert(1)", "data:text/html,x", "file:///etc/passwd", "not a url", 7]) {
      expect(parseBridgeMessage({ type: "desk:open", href })).toBeNull();
    }
    expect(externalHref("ftp://example.com")).toBeNull();
    expect([isSafeHref("https://example.com/a"), isSafeHref("javascript:1")]).toEqual([true, false]);
  });

  it("opens an external link only after the human confirms its destination", () => {
    const yes = stubWindow(true);
    openExternalLink("https://example.com/");
    expect(yes.confirms).toEqual([openLinkConfirmText("https://example.com/")]);
    expect(yes.confirms[0]).toContain("\n\nhttps://example.com/");
    expect(yes.opened).toEqual([["https://example.com/", "_blank", "noopener,noreferrer"]]);
    const no = stubWindow(false);
    runBridgeMessage({ kind: "open", href: "https://example.com/" }, null, () => undefined);
    expect(no.confirms).toHaveLength(1);
    expect(no.opened).toEqual([]);
  });

  it("still routes height reports without a confirm", () => {
    const quiet = stubWindow(true);
    const heights: number[] = [];
    runBridgeMessage({ kind: "height", height: 320 }, null, (h) => heights.push(h));
    expect(heights).toEqual([320]);
    expect(quiet.confirms).toEqual([]);
  });
});

describe("copy from a card", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sweeps the card only once the copy worked", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    vi.stubGlobal("SVGElement", class {});
    vi.stubGlobal("innerWidth", 800);
    vi.stubGlobal("innerHeight", 600);
    const swept = Promise.withResolvers<void>();
    const animate = vi.fn(() => swept.resolve());
    const frame = { animate, getBoundingClientRect: () => ({ left: 0, top: 0, right: 100, bottom: 100 }) } as unknown as HTMLIFrameElement;
    const firstCopy = Promise.reject(new Error("denied"));
    firstCopy.catch(() => undefined);
    const writeText = vi.fn().mockReturnValueOnce(firstCopy).mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    runBridgeMessage({ kind: "copy", text: "a" }, frame, () => undefined);
    await firstCopy.catch(() => undefined);
    await Promise.resolve();
    expect(animate).not.toHaveBeenCalled();
    runBridgeMessage({ kind: "copy", text: "b" }, frame, () => undefined);
    await swept.promise;
    expect(animate).toHaveBeenCalledOnce();
    expect(writeText).toHaveBeenLastCalledWith("b");
  });
});

describe("card asset handoff", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("accepts only /a/:id paths", () => {
    expect(parseBridgeMessage({ type: "desk:asset", path: "/a/clip.mp4" })).toEqual({ kind: "asset", path: "/a/clip.mp4" });
    for (const path of ["/v1/board", "/a/../v1/board", "//evil.example/a/x.png", "https://evil.example/a/x.png", "/a/x.png?y=1", 7]) {
      expect(parseBridgeMessage({ type: "desk:asset", path })).toBeNull();
    }
  });

  it("posts an image, video or text file back to the card, and nothing for other files or failures", async () => {
    const replies: Record<string, () => Promise<Response>> = {
      "/a/clip.mp4": async () => new Response("clip", { headers: { "content-type": "video/mp4" } }),
      "/a/page.txt": async () => new Response("page", { headers: { "content-type": "text/plain; charset=utf-8" } }),
      "/a/notes.json": async () => new Response("{}", { headers: { "content-type": "application/json" } }),
      "/a/gone.png": async () => new Response("", { status: 404, headers: { "content-type": "image/png" } }),
      "/a/offline.png": async () => Promise.reject(new TypeError("offline")),
    };
    vi.stubGlobal("fetch", (path: string) => replies[path]!());
    const postMessage = vi.fn();
    for (const path of Object.keys(replies)) await sendCardAsset({ postMessage } as unknown as Window, path);
    expect(postMessage.mock.calls).toEqual(
      ["/a/clip.mp4", "/a/page.txt"].map((path) => [{ type: "desk:asset", path, blob: expect.any(Blob) }, "*"]),
    );
    expect(await postMessage.mock.calls[0]![0].blob.text()).toBe("clip");
  });
});

describe("engaged-card gesture forwarding", () => {
  const wheel = { type: "desk:wheel", deltaX: 0, deltaY: -12.5, deltaMode: 0, ctrlKey: true, metaKey: false, shiftKey: false, clientX: 40, clientY: 30 };

  it("parses desk:wheel with booleans coerced and an unknown deltaMode read as pixels", () => {
    expect(parseBridgeMessage(wheel)).toEqual({ kind: "wheel", deltaX: 0, deltaY: -12.5, deltaMode: 0, ctrlKey: true, metaKey: false, shiftKey: false, clientX: 40, clientY: 30 });
    expect(parseBridgeMessage({ ...wheel, deltaMode: 1, ctrlKey: "yes", metaKey: 1 })).toMatchObject({ deltaMode: 1, ctrlKey: false, metaKey: false });
    expect(parseBridgeMessage({ ...wheel, deltaMode: 2 })).toMatchObject({ deltaMode: 2 });
    expect(parseBridgeMessage({ ...wheel, deltaMode: 7 })).toMatchObject({ deltaMode: 0 });
    for (const bad of [{ deltaX: Number.NaN }, { deltaY: "1" }, { clientX: Infinity }, { clientY: undefined }]) expect(parseBridgeMessage({ ...wheel, ...bad })).toBeNull();
  });

  it("parses Safari desk:gesture phases and rejects a non-positive scale", () => {
    expect(parseBridgeMessage({ type: "desk:gesture", phase: "change", scale: 1.4, clientX: 1, clientY: 2 })).toEqual({ kind: "gesture", phase: "change", scale: 1.4, clientX: 1, clientY: 2 });
    for (const phase of ["start", "end"]) expect(parseBridgeMessage({ type: "desk:gesture", phase, scale: 1, clientX: 0, clientY: 0 })).toMatchObject({ phase });
    expect(parseBridgeMessage({ type: "desk:gesture", phase: "pinch", scale: 1, clientX: 0, clientY: 0 })).toBeNull();
    expect(parseBridgeMessage({ type: "desk:gesture", phase: "change", scale: 0, clientX: 0, clientY: 0 })).toBeNull();
    expect(parseBridgeMessage({ type: "desk:gesture", phase: "change", scale: 1, clientX: "0", clientY: 0 })).toBeNull();
  });

  const key = (k: Partial<Record<string, unknown>>) => ({ type: "desk:key", phase: "down", key: "", code: "", ...k });

  it("forwards only the canvas shortcuts: Space, zoom, fit, ⌘K and ?", () => {
    const allowed = [
      key({ key: " ", code: "Space" }),
      key({ phase: "up", key: " ", code: "Space" }),
      key({ key: "=", code: "Equal", metaKey: true }),
      key({ key: "-", code: "Minus", ctrlKey: true }),
      key({ key: "0", code: "Digit0", metaKey: true }),
      key({ key: "+", code: "NumpadAdd", ctrlKey: true }),
      key({ key: "!", code: "Digit1", shiftKey: true }),
      key({ key: "@", code: "Digit2", shiftKey: true }),
      key({ key: "k", code: "KeyK", metaKey: true }),
      key({ key: "K", code: "KeyK", ctrlKey: true, shiftKey: true }),
      key({ key: "?", code: "Slash", shiftKey: true }),
    ];
    for (const k of allowed) expect(parseBridgeMessage(k)).toMatchObject({ kind: "key", key: k.key, code: k.code, phase: k.phase });
    const blocked = [
      key({ key: " ", code: "Space", metaKey: true }),
      key({ key: " ", code: "Space", altKey: true }),
      key({ phase: "up", key: "=", code: "Equal", metaKey: true }),
      key({ key: "=", code: "Equal" }),
      key({ key: "=", code: "Equal", metaKey: true, altKey: true }),
      key({ key: "a", code: "KeyA", metaKey: true }),
      key({ key: "!", code: "Digit1", shiftKey: true, altKey: true }),
      key({ key: "!", code: "Digit1", shiftKey: true, metaKey: true }),
      key({ key: "1", code: "Digit1" }),
      key({ key: "2", code: "Digit2" }),
      key({ key: "@", code: "Digit2", shiftKey: true, altKey: true }),
      key({ phase: "up", key: "@", code: "Digit2", shiftKey: true }),
      key({ key: "Backspace", code: "Backspace" }),
      key({ key: "?", code: "Slash", altKey: true }),
      key({ phase: "hold", key: " ", code: "Space" }),
      key({ key: 3, code: "Space" }),
      key({ key: " ", code: null }),
    ];
    for (const k of blocked) expect(parseBridgeMessage(k)).toBeNull();
    expect(isForwardedShortcut({ phase: "down", key: "k", code: "KeyK", metaKey: false, ctrlKey: false, shiftKey: false, altKey: false })).toBe(false);
  });

  it("finds the iframe a message came from", () => {
    const a = { contentWindow: {} } as unknown as HTMLIFrameElement;
    const b = { contentWindow: {} } as unknown as HTMLIFrameElement;
    const source = b.contentWindow as unknown as MessageEventSource;
    expect(findSourceFrame(source, [a, b])).toBe(b);
    expect(findSourceFrame(null, [a, b])).toBeNull();
    expect(findSourceFrame({} as MessageEventSource, [a, b])).toBeNull();
  });

  it("verifies both event.source and event.origin against the configured sandbox origin and rejects spoofed origins", () => {
    const SANDBOX = "http://127.0.0.1:4243";
    const makeFrame = (attrs: Record<string, string | null>) => {
      const win = {} as MessageEventSource;
      return {
        contentWindow: win,
        getAttribute: (name: string) => attrs[name] ?? null,
        hasAttribute: (name: string) => attrs[name] !== undefined && attrs[name] !== null,
      } as unknown as HTMLIFrameElement;
    };

    const sandboxed = makeFrame({ sandbox: "allow-scripts", src: `${SANDBOX}/s/hero?palette=night&rev=1` });
    const srcdocFrame = makeFrame({ sandbox: "allow-scripts", srcdoc: "<p>offline</p>" });
    const evilSrc = makeFrame({ sandbox: "allow-scripts", src: "https://evil.example/s/hero" });
    const sameOriginFrame = makeFrame({ sandbox: "allow-scripts allow-same-origin", src: `${SANDBOX}/s/hero` });
    const unsandboxed = makeFrame({ src: `${SANDBOX}/s/hero` });

    expect(isOpaqueSandboxFrame(sandboxed)).toBe(true);
    expect(isOpaqueSandboxFrame(sameOriginFrame)).toBe(false);
    expect(isOpaqueSandboxFrame(unsandboxed)).toBe(false);
    expect(frameExpectedOrigin(sandboxed, SANDBOX)).toBe(SANDBOX);
    expect(frameExpectedOrigin(srcdocFrame, SANDBOX)).toBe("null");
    expect(frameExpectedOrigin(evilSrc, SANDBOX)).toBeNull();

    expect(findTrustedSourceFrame({ source: sandboxed.contentWindow, origin: SANDBOX }, [sandboxed], SANDBOX)).toBe(sandboxed);
    expect(findTrustedSourceFrame({ source: sandboxed.contentWindow, origin: "null" }, [sandboxed], SANDBOX)).toBe(sandboxed);
    expect(findTrustedSourceFrame({ source: srcdocFrame.contentWindow, origin: "null" }, [srcdocFrame], SANDBOX)).toBe(srcdocFrame);
    expect(findTrustedSourceFrame({ source: sandboxed.contentWindow, origin: "https://evil.example" }, [sandboxed], SANDBOX)).toBeNull();
    expect(findTrustedSourceFrame({ source: sandboxed.contentWindow, origin: "http://127.0.0.1:9999" }, [sandboxed], SANDBOX)).toBeNull();
    expect(findTrustedSourceFrame({ source: sandboxed.contentWindow, origin: "" }, [sandboxed], SANDBOX)).toBeNull();
    expect(findTrustedSourceFrame({ source: {} as MessageEventSource, origin: SANDBOX }, [sandboxed], SANDBOX)).toBeNull();
    expect(findTrustedSourceFrame({ source: evilSrc.contentWindow, origin: "null" }, [evilSrc], SANDBOX)).toBeNull();
    expect(findTrustedSourceFrame({ source: sameOriginFrame.contentWindow, origin: "null" }, [sameOriginFrame], SANDBOX)).toBeNull();
    expect(findTrustedSourceFrame({ source: unsandboxed.contentWindow, origin: "null" }, [unsandboxed], SANDBOX)).toBeNull();
    expect(isTrustedBridgeEvent({ source: sandboxed.contentWindow, origin: "https://evil.example" }, sandboxed, SANDBOX)).toBe(false);
    expect(isTrustedBridgeEvent({ source: sandboxed.contentWindow, origin: SANDBOX }, sandboxed, SANDBOX)).toBe(true);
    expect(isTrustedBridgeEvent({ source: sandboxed.contentWindow, origin: SANDBOX }, null, SANDBOX)).toBe(false);
    expect(isTrustedBridgeOrigin("https://evil.example", SANDBOX, true)).toBe(false);
  });

  it("allows only http(s) and safe /a/ asset URLs in isSafeMediaUrl", () => {
    for (const ok of ["https://cdn.example.com/a.jpg", "http://127.0.0.1:4242/a/img.png", "/a/shot-1.png"]) {
      expect(isSafeMediaUrl(ok)).toBe(true);
    }
    for (const bad of ["javascript:alert(1)", "data:image/svg+xml,<svg/>", "file:///etc/passwd", "//evil.com/a.png", "/a/../etc/passwd", ""]) {
      expect(isSafeMediaUrl(bad)).toBe(false);
    }
  });
});
