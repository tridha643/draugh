// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { hostSandboxOrigin, mountViewer, shadowCss, type ViewerHandle } from "./embed";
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
  const ready = Promise.withResolvers<void>();
  const onReady = host.onReady;
  host = { ...host, onReady: () => (onReady?.(), ready.resolve()) };
  const handle = mountViewer(el, host);
  await ready.promise;
  const shadow = el.shadowRoot;
  if (shadow === null) throw new Error("viewer did not mount");
  const expectedPalette = typeof board.palette === "string" ? board.palette : "light";
  const expectReadonly = host.readonly === true || board.readonly === true;
  const expectedCards = Array.isArray(board.cards) ? board.cards.length : 0;
  const expectedMarks = Array.isArray(board.marks) ? board.marks.length : 0;
  const expectedInk = Array.isArray(board.ink) ? board.ink.length : 0;
  await vi.waitFor(
    () => {
      expect(shadow.querySelector(".draugh-root .app")).not.toBeNull();
      expect(el.dataset.palette).toBe(expectedPalette);
      if (expectReadonly) {
        expect(shadow.querySelector(".app")?.hasAttribute("data-readonly")).toBe(true);
        expect(shadow.querySelector(".canvas")?.getAttribute("data-tool")).toBe("hand");
        expect(shadow.querySelector(".ws-rail, .ws-toggle")).toBeNull();
      }
      if (expectedCards > 0) expect(shadow.querySelectorAll(".card")).toHaveLength(expectedCards);
      if (expectedMarks > 0) expect(shadow.querySelectorAll(".mark-note")).toHaveLength(expectedMarks);
      if (expectedInk > 0) expect(shadow.querySelectorAll("[data-ink-id]")).toHaveLength(expectedInk);
    },
    { interval: 5 },
  );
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
  it("asks about selected card revisions and submits only the new mark", async () => {
    vi.spyOn(HTMLIFrameElement.prototype, "src", "set").mockImplementation(() => {});
    const { shadow, fetchMock } = await mount({ router: memoryRouter(null).router }, {
      cards: [
        { id: "plan", title: "Plan", kind: "md", rev: 3, frame: { x: 0, y: 0, w: 400, h: 200 } },
        { id: "change", title: "Change", kind: "diff", rev: 7, frame: { x: 500, y: 0, w: 400, h: 200 } },
      ],
    });
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "a", ctrlKey: true }));
    const ask = '[aria-label="Ask about selection"]';
    await vi.waitFor(() => expect(shadow.querySelector("button" + ask)).not.toBeNull(), { interval: 5 });
    shadow.querySelector<HTMLButtonElement>("button" + ask)!.click();
    await vi.waitFor(() => expect(shadow.querySelector("textarea" + ask)).not.toBeNull(), { interval: 5 });
    const field = shadow.querySelector<HTMLTextAreaElement>("textarea" + ask)!;
    const send = shadow.querySelector<HTMLButtonElement>(".gen-btn--primary")!;
    expect(Array.from(shadow.querySelectorAll("figcaption"), (el) => el.textContent)).toEqual(["v3 · Plan", "v7 · Change"]);
    expect(send.disabled).toBe(true);
    field.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, composed: true }));
    const type = (text: string) => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, text);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    };
    type("x".repeat(8000));
    await vi.waitFor(() => expect(shadow.querySelector(".gen-dialog__status")?.textContent).toContain("Shorten"), { interval: 5 });
    expect(send.disabled).toBe(true);
    type("How do these differ?");
    await vi.waitFor(() => expect(send.disabled).toBe(false), { interval: 5 });
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }));
    send.click();
    await vi.waitFor(() => expect(shadow.querySelector(".toast__text")?.textContent).toContain("Couldn’t save"), { interval: 5 });
    expect(field.value).toBe("How do these differ?");
    fetchMock.mockResolvedValueOnce(Response.json({ id: "m8" }))
      .mockResolvedValueOnce(Response.json({ markIds: ["m8"], seq: 3, submittedAt: "2026-01-01T00:00:00Z" }));
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }));
    await vi.waitFor(() => expect(shadow.querySelector("textarea" + ask)).toBeNull(), { interval: 5 });
    const marks = fetchMock.mock.calls.filter(([url]) => url === "/v1/marks");
    expect(marks).toHaveLength(2);
    const request = JSON.parse(marks[1]![1].body);
    expect(request.target).toEqual({ cardId: null, x: 0, y: 0, w: 900, h: 200 });
    expect(request.text).toContain("plan@3, change@7");
    expect(request.text).toContain("one new Markdown card");
    expect(request.text).toContain("How do these differ?");
    expect(fetchMock).toHaveBeenCalledWith("/v1/feedback/submit", expect.objectContaining({
      body: JSON.stringify({ markIds: ["m8"] }),
    }));
  });

  it("keeps a confirmed card prompt as a draft when the server rejects the review", async () => {
    vi.spyOn(HTMLIFrameElement.prototype, "src", "set").mockImplementation(function (this: HTMLIFrameElement) {
      this.srcdoc = "<p>Plan</p>";
    });
    const { shadow, fetchMock } = await mount({ router: memoryRouter(null).router }, {
      cards: [{ id: "doc", title: "Plan", kind: "html", frame: { x: 0, y: 0, w: 640, h: 400 } }],
    });
    const frame = await vi.waitUntil(() => shadow.querySelector<HTMLIFrameElement>("iframe.artifact-frame"), { interval: 5 });
    vi.stubGlobal("confirm", () => true);
    fetchMock.mockResolvedValueOnce(Response.json({ id: "m7", text: "Explain retries" }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    window.dispatchEvent(new MessageEvent("message", {
      source: frame.contentWindow, origin: "null", data: { type: "desk:send-prompt", text: "Explain retries" },
    }));

    await vi.waitFor(() => expect(shadow.querySelector(".toast__text")?.textContent).toContain("Couldn’t send"), { interval: 5 });
    expect(shadow.querySelector('[data-mark-id="m7"]')?.getAttribute("data-send-state")).toBe("draft");
    expect(fetchMock).toHaveBeenCalledWith("/v1/feedback/submit", expect.objectContaining({
      body: JSON.stringify({ markIds: ["m7"], message: "Explain retries" }),
    }));
  });

  it("sweeps the copied note and Cards inside the shadow root", async () => {
    const { shadow } = await mount({ router: memoryRouter(null).router }, {
      cards: [{ id: "doc", title: "Plan", kind: "md", frame: { x: 0, y: 0, w: 640, h: 400 } }],
      marks: [{ id: "m1", label: "#m1", cardId: null, status: "open", note: { text: "Shorter title", dx: 0, dy: 0 } }],
    });
    const swept: Element[] = [];
    const noteSwept = Promise.withResolvers<void>();
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 100));
    Element.prototype.animate = function (this: Element) {
      swept.push(this);
      noteSwept.resolve();
      return { cancel: () => undefined } as Animation;
    };
    vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    try {
      shadow.querySelector<HTMLButtonElement>(".mark-note__copy")!.click();
      await noteSwept.promise;
      expect(swept).toEqual([shadow.querySelector(".mark-note")]);
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true }));
      await vi.waitFor(() => expect(shadow.querySelector(".card[data-selected]")).not.toBeNull(), { interval: 5 });
      window.dispatchEvent(new ClipboardEvent("copy", { clipboardData: new DataTransfer(), cancelable: true }));
      expect(swept.at(-1)).toBe(shadow.querySelector(".card"));
    } finally {
      Reflect.deleteProperty(Element.prototype, "animate");
    }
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
    await vi.waitFor(() => expect(el.dataset.palette).toBe("light"));
    expect(onThemeChange).toHaveBeenLastCalledWith(expect.objectContaining({ "--ground": expect.any(String) }), {
      palette: "light",
    });
    expect(onReady).toHaveBeenCalled();
    expect(shadow.querySelector('[aria-label="Tools"]')).not.toBeNull();
    expect(shadow.querySelector(".ws-brand")?.textContent).toBe("Draugh");
  });

  it("imports a .tldr from the dock as one undoable addition and downloads a native canvas file", async () => {
    const { shadow } = await mount({ router: memoryRouter(null).router }, {
      ink: [{ kind: "rect", id: "original", seed: 4, x1: 0, y1: 0, x2: 100, y2: 80 }],
    });
    const file = new File([JSON.stringify({
      tldrawFileFormatVersion: 1,
      schema: { schemaVersion: 2, sequences: {} },
      records: [
        { typeName: "page", id: "page:p" },
        { typeName: "shape", type: "geo", id: "shape:c", parentId: "page:p", x: 10, y: 20, props: { geo: "cloud", w: 100, h: 70 } },
      ],
    })], "sketch.tldr");
    const pick = vi.spyOn(HTMLInputElement.prototype, "click");
    const download = vi.spyOn(HTMLAnchorElement.prototype, "click");
    const blob = vi.spyOn(URL, "createObjectURL");
    const click = async (selector: string) => {
      const button = await vi.waitFor(
        () => {
          const element = shadow.querySelector<HTMLButtonElement>(selector);
          if (!element) throw new Error("Missing " + selector);
          return element;
        },
        { interval: 5 },
      );
      button.click();
    };
    try {
      await click("[data-overflow-toggle] button");
      await click('[data-action="import-tldr"]');
      const picker: unknown = pick.mock.contexts.at(-1);
      if (!(picker instanceof HTMLInputElement)) throw new Error("Missing file picker");
      expect(picker.accept).toBe(".tldr");
      const files = new DataTransfer();
      files.items.add(file);
      picker.files = files.files;
      picker.dispatchEvent(new Event("change"));
      await vi.waitFor(() => expect(shadow.querySelector('[data-ink-kind="cloud"]')).not.toBeNull(), { interval: 5 });
      expect(shadow.querySelector('[data-ink-id="original"]')).not.toBeNull();
      await click("[data-overflow-toggle] button");
      await click('[data-action="export-tldr"]');
      await vi.waitFor(() => expect(shadow.textContent).toContain("Exported canvas"), { interval: 5 });
      expect(download.mock.contexts).toMatchObject([{ download: "main.tldr" }]);
      const exported = blob.mock.calls[0]?.[0];
      if (!(exported instanceof Blob)) throw new Error("Missing exported file");
      const json = await exported.text();
      expect(JSON.parse(json).records.filter((r: { typeName: string }) => r.typeName === "shape")).toHaveLength(2);
      await click('button[aria-label^="Undo"]');
      await vi.waitFor(() => expect(shadow.querySelector('[data-ink-kind="cloud"]')).toBeNull(), { interval: 5 });
      expect(shadow.querySelector('[data-ink-id="original"]')).not.toBeNull();
    } finally {
      blob.mockRestore();
      download.mockRestore();
      pick.mockRestore();
    }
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
    expect(shadow.querySelector(".activity-toggle")).toBeNull();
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

  it("configures the host sandboxOrigin in embed mode", async () => {
    const SANDBOX = "https://sandbox.example";
    await mount({
      sandboxOrigin: `${SANDBOX}/extra`,
      router: memoryRouter(null).router,
    });
    expect(hostSandboxOrigin()).toBe(SANDBOX);
  });
});
