// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { findTrustedSourceFrame, hostSandboxOrigin, mountViewer, shadowCss, type ViewerHandle } from "./embed";
import { activeHost, type DraughHost, type Route } from "./host";

const BASE_URL = "https://desk.example/u/tri";

interface Rig {
  readonly el: HTMLElement;
  readonly handle: ViewerHandle;
  readonly fetchMock: ReturnType<typeof vi.fn>;
  readonly shadow: ShadowRoot;
}

let mounted: Rig | null = null;

const stubFetch = (board: Record<string, unknown>) => {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/v1/board")) return Response.json({ cards: [], seq: 1, palette: "light", ...board });
    if (url.includes("/v1/workspace")) return Response.json({ projects: [], boards: [] });
    return new Response("{}", { status: 404 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
};

const mount = async (host: DraughHost, board: Record<string, unknown> = {}): Promise<Rig> => {
  const fetchMock = stubFetch(board);
  const el = document.createElement("div");
  document.body.append(el);
  const ready = new Promise<void>((done) => {
    const onReady = host.onReady;
    host = { ...host, onReady: () => (onReady?.(), done()) };
  });
  const handle = mountViewer(el, host);
  await ready;
  // Let the post-load renders (readonly flag, palette effect) commit.
  await new Promise((done) => setTimeout(done, 50));
  const shadow = el.shadowRoot;
  if (shadow === null) throw new Error("viewer did not mount");
  mounted = { el, handle, fetchMock, shadow };
  return mounted;
};

const memoryRouter = (boardId: string | null) => {
  const navigate = vi.fn<(to: Route) => void>();
  return { navigate, router: { get: () => ({ boardId }), navigate, subscribe: () => () => undefined } };
};

afterEach(() => {
  mounted?.handle.unmount();
  mounted?.el.remove();
  mounted = null;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("shadowCss", () => {
  it("re-homes document-level selectors onto the shadow host and drops @font-face", () => {
    const css = [
      '@font-face { font-family: "X"; src: url(x.woff2); }',
      ':root,\n:root[data-palette="night"] { --ground: #000; }',
      ':root[data-palette="light"] { --ground: #fff; }',
      ":root { --mark: red; }",
      "html {\n  -webkit-font-smoothing: antialiased;\n}",
      "html,\nbody,\n#root {\n  margin: 0;\n}",
    ].join("\n");
    expect(shadowCss(css)).toBe(
      [
        "",
        ':host,\n:host([data-palette="night"]) { --ground: #000; }',
        ':host([data-palette="light"]) { --ground: #fff; }',
        ":host { --mark: red; }",
        ":host {\n  -webkit-font-smoothing: antialiased;\n}",
        ":host,\n.draugh-root {\n  margin: 0;\n}",
      ].join("\n"),
    );
  });
});

describe("mountViewer", () => {
  it("keeps a confirmed card prompt as a draft when the server rejects the review", async () => {
    // Keep the sandbox local while exercising the real iframe message listener.
    vi.spyOn(HTMLIFrameElement.prototype, "src", "set").mockImplementation(function (this: HTMLIFrameElement) {
      this.srcdoc = "<p>Plan</p>";
    });
    const { shadow, fetchMock } = await mount({ router: memoryRouter(null).router }, {
      cards: [{ id: "doc", title: "Plan", kind: "html", frame: { x: 0, y: 0, w: 640, h: 400 } }],
    });
    const frame = shadow.querySelector<HTMLIFrameElement>("iframe.artifact-frame")!;
    vi.stubGlobal("confirm", () => true);
    fetchMock.mockResolvedValueOnce(Response.json({ id: "m7", text: "Explain retries" }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    window.dispatchEvent(new MessageEvent("message", {
      source: frame.contentWindow, origin: "null", data: { type: "desk:send-prompt", text: "Explain retries" },
    }));

    await vi.waitFor(() => expect(shadow.querySelector(".toast__text")?.textContent).toContain("Couldn’t send"));
    expect(shadow.querySelector('[data-mark-id="m7"]')?.getAttribute("data-send-state")).toBe("draft");
    expect(fetchMock).toHaveBeenCalledWith("/v1/feedback/submit", expect.objectContaining({
      body: JSON.stringify({ markIds: ["m7"], message: "Explain retries" }),
    }));
  });

  it("renders the canvas in a shadow root against the host's API base, router, and theme hooks", async () => {
    const { router, navigate } = memoryRouter("side");
    const onThemeChange = vi.fn();
    const onReady = vi.fn();
    const { el, shadow, fetchMock } = await mount({ baseUrl: `${BASE_URL}/`, router, onThemeChange, onReady });

    expect(shadow.querySelector("style")?.textContent).toContain(".draugh-root { position: absolute; inset: 0; }");
    expect(shadow.querySelector(".draugh-root .app")).not.toBeNull();
    expect(document.body.querySelector(".app")).toBeNull();
    expect(fetchMock).toHaveBeenCalledWith(`${BASE_URL}/v1/board?board=side`, expect.anything());
    expect(navigate).toHaveBeenCalledWith({ boardId: "side" }, { replace: true });
    expect(el.dataset.palette).toBe("light");
    expect(onThemeChange).toHaveBeenLastCalledWith(expect.objectContaining({ "--ground": expect.any(String) }), {
      palette: "light",
    });
    expect(onReady).toHaveBeenCalled();
    expect(shadow.querySelector('[aria-label="Tools"]')).not.toBeNull();
    expect(shadow.querySelector(".ws-brand")?.textContent).toBe("Draugh");
  });

  it("hides the wordmark when the host brands its own chrome", async () => {
    const { shadow } = await mount({ hideBrand: true, router: memoryRouter(null).router });
    expect(shadow.querySelector(".ws-rail")).not.toBeNull();
    expect(shadow.querySelector(".ws-brand")).toBeNull();
  });

  it("drops edit chrome and writes when the server marks the board read-only", async () => {
    const { shadow } = await mount({ router: memoryRouter(null).router }, { readonly: true });
    expect(shadow.querySelector(".app")?.hasAttribute("data-readonly")).toBe(true);
    expect(shadow.querySelector('[aria-label="Tools"]')).toBeNull();
    expect(shadow.querySelector(".ws-rail, .ws-toggle")).toBeNull();
    expect(shadow.querySelector<HTMLElement>(".activity-toggle")?.hidden).toBe(true);
    expect(shadow.querySelector(".canvas")?.getAttribute("data-tool")).toBe("hand");
  });

  it("honors a read-only host even when the server would allow writes", async () => {
    const { shadow, fetchMock } = await mount({ readonly: true, router: memoryRouter(null).router });
    expect(shadow.querySelector('[aria-label="Tools"]')).toBeNull();
    const methods = fetchMock.mock.calls.map(([, init]) => (init as RequestInit | undefined)?.method ?? "GET");
    expect(methods.filter((method) => method !== "GET")).toEqual([]);
  });

  it("unmounts cleanly and resets the engine for the next mount", async () => {
    const rig = await mount({ readonly: true, router: memoryRouter(null).router });
    rig.handle.unmount();
    mounted = null;
    expect(rig.shadow.childNodes).toHaveLength(0);
    expect(rig.el.dataset.palette).toBeUndefined();
    expect(activeHost()).toEqual({});
    rig.el.remove();
  });

  it("configures host sandboxOrigin and rejects spoofed postMessage origins in embed mode", async () => {
    const SANDBOX = "https://sandbox.example";
    const { shadow } = await mount({
      sandboxOrigin: `${SANDBOX}/extra`,
      router: memoryRouter(null).router,
    });
    expect(hostSandboxOrigin()).toBe(SANDBOX);
    const frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-scripts");
    frame.setAttribute("src", `${SANDBOX}/s/hero`);
    const fakeWin = {} as MessageEventSource;
    Object.defineProperty(frame, "contentWindow", { value: fakeWin });
    shadow.append(frame);
    expect(findTrustedSourceFrame({ source: fakeWin, origin: "https://evil.example" }, [frame], SANDBOX)).toBeNull();
    expect(findTrustedSourceFrame({ source: fakeWin, origin: SANDBOX }, [frame], SANDBOX)).toBe(frame);
    expect(findTrustedSourceFrame({ source: fakeWin, origin: "null" }, [frame], SANDBOX)).toBe(frame);
  });
});
