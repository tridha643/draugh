import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MAX_PROMPT_CHARS,
  PROMPT_MUTE_MS,
  cleanPrompt,
  externalHref,
  isPromptMuted,
  isSafeHref,
  mutePrompts,
  openExternalLink,
  openLinkConfirmText,
  parseBridgeMessage,
  promptConfirmText,
  promptNoteText,
  runBridgeMessage,
  type PromptMutes,
} from "./bridge";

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
    expect([isSafeHref("https://x.com/a"), isSafeHref("javascript:1")]).toEqual([true, false]);
  });

  it("opens an external link only after the human confirms its destination", () => {
    const yes = stubWindow(true);
    openExternalLink("https://example.com/");
    expect(yes.confirms).toEqual([openLinkConfirmText("https://example.com/")]);
    expect(yes.confirms[0]).toContain("\n\nhttps://example.com/");
    expect(yes.opened).toEqual([["https://example.com/", "_blank", "noopener,noreferrer"]]);
    const no = stubWindow(false);
    runBridgeMessage({ kind: "open", href: "https://example.com/" }, () => undefined);
    expect(no.confirms).toHaveLength(1);
    expect(no.opened).toEqual([]);
  });

  it("still routes height reports without a confirm", () => {
    const quiet = stubWindow(true);
    const heights: number[] = [];
    runBridgeMessage({ kind: "height", height: 320 }, (h) => heights.push(h));
    expect(heights).toEqual([320]);
    expect(quiet.confirms).toEqual([]);
  });
});
