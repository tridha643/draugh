import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultLiveTransport, hostSandboxOrigin, resetEngine, setEngine } from "./host";

describe("host runtime globals", () => {
  afterEach(() => {
    resetEngine();
    vi.unstubAllGlobals();
  });

  it("reads server-injected sandbox origin and live transport when embed host omits them", () => {
    vi.stubGlobal("window", {
      __DRAUGH_SANDBOX_ORIGIN__: "https://draugh.example.workers.dev/extra",
      __DRAUGH_LIVE_TRANSPORT__: "ws",
    });
    expect(hostSandboxOrigin()).toBe("https://draugh.example.workers.dev");
    expect(defaultLiveTransport()).toBe("ws");
  });

  it("prefers explicit embed host configuration over window globals and defaults to sse", () => {
    vi.stubGlobal("window", {
      __DRAUGH_SANDBOX_ORIGIN__: "https://global.example",
      __DRAUGH_LIVE_TRANSPORT__: "ws",
    });
    setEngine({ sandboxOrigin: "https://embed.example/path", liveTransport: "sse" }, null);
    expect(hostSandboxOrigin()).toBe("https://embed.example");
    expect(defaultLiveTransport()).toBe("sse");

    resetEngine();
    vi.stubGlobal("window", {});
    expect(hostSandboxOrigin()).toBeUndefined();
    expect(defaultLiveTransport()).toBe("sse");
  });
});
