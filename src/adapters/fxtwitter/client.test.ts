import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { parseTweetRef, type TweetRef } from "../../domain/tweet-ref.ts";
import { MAX_X_RESPONSE_BYTES } from "../../domain/limits.ts";
import { makeXHydrator } from "./client.ts";
import { syndicationToken } from "./fallback-posts.ts";

type Route = { readonly status: number; readonly body: unknown } | "network-error";

const offlineFetch = (routes: Record<string, Route>) => {
  const requested: string[] = [];
  const fetchImpl = async (input: RequestInfo | URL): Promise<Response> => {
    const url = String(input);
    requested.push(url);
    const match = Object.entries(routes).find(([prefix]) => url.startsWith(prefix))?.[1];
    if (match === undefined || match === "network-error") throw new TypeError("fetch failed");
    return new Response(JSON.stringify(match.body), { status: match.status });
  };
  return { fetchImpl, requested };
};

const ref = (input: string): TweetRef => {
  const parsed = parseTweetRef(input);
  if (parsed === null) throw new Error(`bad ref ${input}`);
  return parsed;
};

const FX_STATUS = "https://api.fxtwitter.com/2/status/";
const FX_THREAD = "https://api.fxtwitter.com/2/thread/";
const VX = "https://api.vxtwitter.com/Twitter/status/";
const SYN = "https://cdn.syndication.twimg.com/tweet-result";

const fxPost = {
  code: 200,
  status: {
    id: "111",
    url: "https://x.com/alice/status/111",
    text: "  shipping desk today  ",
    created_at: "Wed Jan 14 10:00:00 +0000 2026",
    author: { screen_name: "alice", name: "Alice" },
    quote: { text: "quoted take" },
    media: { photos: [{ url: "https://pbs.twimg.com/a.jpg" }], videos: [{ url: "https://video.twimg.com/b.mp4" }] },
  },
};

const hydrate = (routes: Record<string, Route>, input: string, includeThread = false) => {
  const fake = offlineFetch(routes);
  const effect = makeXHydrator({ fetchImpl: fake.fetchImpl }).hydrate(ref(input), { includeThread });
  return { fake, effect };
};

describe("adapters/fxtwitter/client", () => {
  it("extracts typed photo and video media from media.all", async () => {
    const all = [
      { type: "photo", url: "https://pbs.twimg.com/p.jpg" },
      { type: "video", url: "https://video.twimg.com/v.mp4", thumbnail_url: "https://pbs.twimg.com/v.jpg" },
      { type: "gif", url: "https://video.twimg.com/g.mp4", thumbnail_url: "  " },
      { type: "video" },
      { url: "https://pbs.twimg.com/untyped.jpg" },
    ];
    const body = { code: 200, status: { ...fxPost.status, media: { all } } };
    const { effect } = hydrate({ [FX_STATUS]: { status: 200, body } }, "https://x.com/alice/status/111");
    const post = await Effect.runPromise(effect);
    expect(post.media).toEqual([
      { type: "photo", url: "https://pbs.twimg.com/p.jpg" },
      { type: "video", url: "https://video.twimg.com/v.mp4", poster: "https://pbs.twimg.com/v.jpg" },
      { type: "video", url: "https://video.twimg.com/g.mp4" },
      { type: "photo", url: "https://pbs.twimg.com/untyped.jpg" },
    ]);
    expect(post.mediaUrls).toEqual([
      "https://pbs.twimg.com/p.jpg",
      "https://video.twimg.com/v.mp4",
      "https://video.twimg.com/g.mp4",
      "https://pbs.twimg.com/untyped.jpg",
    ]);
  });

  it("normalizes an FxTwitter v2 post", async () => {
    const { fake, effect } = hydrate({ [FX_STATUS]: { status: 200, body: fxPost } }, "https://x.com/alice/status/111");
    expect(await Effect.runPromise(effect)).toEqual({
      id: "111",
      url: "https://x.com/alice/status/111",
      authorHandle: "alice",
      authorName: "Alice",
      createdAt: "Wed Jan 14 10:00:00 +0000 2026",
      text: "shipping desk today",
      articleTitle: null,
      articleMarkdown: null,
      quoteText: "quoted take",
      mediaUrls: ["https://pbs.twimg.com/a.jpg", "https://video.twimg.com/b.mp4"],
      thread: [],
      source: "fxtwitter",
    });
    expect(fake.requested).toEqual([`${FX_STATUS}111`]);
  });

  it("renders a Draft.js X Article to markdown", async () => {
    const article = {
      title: "Why desks",
      content: {
        blocks: [
          { type: "header-two", text: "Intro" },
          { type: "unstyled", text: "Read the docs", entityRanges: [{ key: 0, offset: 9, length: 4 }] },
        ],
        entityMap: { "0": { type: "LINK", data: { url: "https://desk.dev" } } },
      },
    };
    const body = { code: 200, tweet: { id: "222", text: "", author: { screen_name: "bob" }, article } };
    const { effect } = hydrate({ [FX_STATUS]: { status: 200, body } }, "222");
    const snapshot = await Effect.runPromise(effect);
    expect(snapshot).toMatchObject({
      url: "https://x.com/i/status/222",
      authorHandle: "bob",
      text: null,
      articleTitle: "Why desks",
      articleMarkdown: "## Intro\n\nRead the [docs](https://desk.dev)",
      mediaUrls: [],
    });
  });

  it("fetches the thread only when asked", async () => {
    const thread = {
      code: 200,
      thread: [
        { id: "111", text: "1/2 first", author: { screen_name: "alice" } },
        { id: 112, text: "2/2 second", author: { screen_name: "alice" } },
        { id: "113" },
        { id: "not-a-snowflake", text: "dropped" },
        { text: "dropped, no id" },
      ],
    };
    const routes = { [FX_STATUS]: { status: 200, body: fxPost }, [FX_THREAD]: { status: 200, body: thread } };
    const withThread = hydrate(routes, "111", true);
    expect((await Effect.runPromise(withThread.effect)).thread).toEqual([
      { id: "111", authorHandle: "alice", text: "1/2 first" },
      { id: "112", authorHandle: "alice", text: "2/2 second" },
      { id: "113", authorHandle: null, text: "" },
    ]);
    expect(withThread.fake.requested).toEqual([`${FX_STATUS}111`, `${FX_THREAD}111`]);

    const brokenThread = hydrate(
      { [FX_STATUS]: { status: 200, body: fxPost }, [FX_THREAD]: "network-error" },
      "111",
      true,
    );
    expect((await Effect.runPromise(brokenThread.effect)).thread).toEqual([]);
  });

  it("falls back to vxtwitter when FxTwitter is down", async () => {
    const vx = {
      tweetID: "333",
      tweetURL: "https://twitter.com/carol/status/333",
      user_screen_name: "carol",
      user_name: "Carol",
      date: "Thu Jan 15 10:00:00 +0000 2026",
      text: "vx text",
      mediaURLs: ["https://pbs.twimg.com/c.jpg"],
      article: { title: "Art", preview_text: "preview" },
      qrt: { text: "vx quote" },
    };
    const { fake, effect } = hydrate(
      { [FX_STATUS]: { status: 503, body: null }, [VX]: { status: 200, body: vx } },
      "333",
      true,
    );
    expect(await Effect.runPromise(effect)).toEqual({
      id: "333",
      url: "https://twitter.com/carol/status/333",
      authorHandle: "carol",
      authorName: "Carol",
      createdAt: "Thu Jan 15 10:00:00 +0000 2026",
      text: "vx text",
      articleTitle: "Art",
      articleMarkdown: "preview",
      quoteText: "vx quote",
      mediaUrls: ["https://pbs.twimg.com/c.jpg"],
      thread: [],
      source: "vxtwitter",
    });
    expect(fake.requested).toEqual([`${FX_STATUS}333`, `${VX}333`]);
  });

  it("falls back to X syndication when FxTwitter and vxtwitter both fail", async () => {
    const syn = {
      id_str: "444",
      created_at: "2026-01-15T10:00:00.000Z",
      text: "syndicated",
      user: { screen_name: "dan", name: "Dan" },
      quoted_tweet: { text: "syn quote" },
      mediaDetails: [{ media_url_https: "https://pbs.twimg.com/d.jpg" }, {}],
    };
    const routes = {
      [FX_STATUS]: { status: 200, body: { unexpected: true, status: "weird" } },
      [VX]: "network-error",
      [SYN]: { status: 200, body: syn },
    } satisfies Record<string, Route>;
    const { fake, effect } = hydrate(routes, "https://x.com/dan/status/444");
    expect(await Effect.runPromise(effect)).toMatchObject({
      url: "https://x.com/dan/status/444",
      authorHandle: "dan",
      text: "syndicated",
      quoteText: "syn quote",
      mediaUrls: ["https://pbs.twimg.com/d.jpg"],
      source: "syndication",
    });
    expect(fake.requested.at(-1)).toBe(`${SYN}?id=444&token=${syndicationToken("444")}`);
  });

  it("keeps the handle from the link when syndication names no author", async () => {
    const routes = { [SYN]: { status: 200, body: { id_str: "444", text: "syndicated" } } };
    const { effect } = hydrate(routes, "https://x.com/dan/status/444");
    expect(await Effect.runPromise(effect)).toMatchObject({ authorHandle: "dan", source: "syndication" });
  });

  it("maps 404s, error envelopes, and tombstones to NotFoundError without fallbacks", async () => {
    const cases: ReadonlyArray<Route> = [
      { status: 404, body: { code: 404 } },
      { status: 200, body: { code: 401 } },
      { status: 200, body: { code: 200, status: { type: "tombstone" } } },
      { status: 200, body: { code: 200 } },
    ];
    for (const route of cases) {
      const { fake, effect } = hydrate({ [FX_STATUS]: route }, "555");
      expect(await Effect.runPromise(Effect.flip(effect))).toMatchObject({ _tag: "NotFoundError" });
      expect(fake.requested).toEqual([`${FX_STATUS}555`]);
    }
  });

  it("fails with UnavailableError when every provider is unreachable", async () => {
    const { fake, effect } = hydrate({}, "666");
    expect(await Effect.runPromise(Effect.flip(effect))).toMatchObject({
      _tag: "UnavailableError",
      retryAfterSeconds: 30,
    });
    expect(fake.requested).toHaveLength(3);
  });

  it("enforces redirect: error, timeout signal, safe post URLs, and the 5 MiB response byte cap", async () => {
    const seenInit: Array<RequestInit | undefined> = [];
    const respond = (handler: (url: string, init?: RequestInit) => Response) => {
      const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> =>
        handler(String(input), init);
      return fetchImpl;
    };
    const safeFx = await Effect.runPromise(
      makeXHydrator({
        fetchImpl: respond((url, init) => {
          seenInit.push(init);
          return url.startsWith(FX_STATUS)
            ? Response.json({
                code: 200,
                status: { ...fxPost.status, url: "http://127.0.0.1:4242/auth/approve" },
              })
            : new Response(null, { status: 404 });
        }),
      }).hydrate(ref("https://x.com/alice/status/111"), { includeThread: false }),
    );
    expect(safeFx.url).toBe("https://x.com/alice/status/111");
    expect(seenInit[0]?.redirect).toBe("error");
    expect(seenInit[0]?.signal).toBeInstanceOf(AbortSignal);
    expect(new Headers(seenInit[0]?.headers).get("accept")).toBe("application/json");

    let errorBodyCancelled = false;
    const safeVx = await Effect.runPromise(
      makeXHydrator({
        fetchImpl: respond((url) => {
          if (url.startsWith(FX_STATUS)) {
            return new Response(
              new ReadableStream<Uint8Array>({
                start(controller) {
                  controller.enqueue(new TextEncoder().encode(JSON.stringify(fxPost)));
                },
                cancel() {
                  errorBodyCancelled = true;
                },
              }),
              { status: 503 },
            );
          }
          if (url.startsWith(VX)) {
            return Response.json({ tweetID: "333", tweetURL: "file:///etc/passwd", text: "vx" });
          }
          return new Response(null, { status: 404 });
        }),
      }).hydrate(ref("333"), { includeThread: false }),
    );
    expect(safeVx.url).toBe("https://x.com/i/status/333");
    expect(safeVx.source).toBe("vxtwitter");
    expect(errorBodyCancelled).toBe(true);

    const baseJson = JSON.stringify({ code: 200, status: { ...fxPost.status, id: "444" } });
    const exactBody = `${" ".repeat(MAX_X_RESPONSE_BYTES - Buffer.byteLength(baseJson, "utf8"))}${baseJson}`;
    const exactResponses: Response[] = [];
    const exactOk = await Effect.runPromise(
      makeXHydrator({
        fetchImpl: respond(() => {
          const res = new Response(exactBody, {
            status: 200,
            headers: { "content-length": String(MAX_X_RESPONSE_BYTES) },
          });
          exactResponses.push(res);
          return res;
        }),
      }).hydrate(ref("444"), { includeThread: false }),
    );
    expect(exactOk.source).toBe("fxtwitter");
    expect(exactResponses[0]?.body?.locked).toBe(false);

    let headerCancelled = false;
    let streamCancelled = false;
    const hydrated = await Effect.runPromise(
      makeXHydrator({
        fetchImpl: respond((url) => {
          if (url.startsWith(FX_STATUS)) {
            return new Response(
              new ReadableStream<Uint8Array>({
                cancel() {
                  headerCancelled = true;
                },
              }),
              { status: 200, headers: { "content-length": String(MAX_X_RESPONSE_BYTES + 1) } },
            );
          }
          if (url.startsWith(VX)) {
            return new Response(
              new ReadableStream<Uint8Array>({
                pull(controller) {
                  controller.enqueue(new Uint8Array(1024 * 1024));
                },
                cancel() {
                  streamCancelled = true;
                },
              }),
              { status: 200 },
            );
          }
          return Response.json({ id_str: "777", text: "from syndication" });
        }),
      }).hydrate(ref("777"), { includeThread: false }),
    );
    expect(hydrated).toMatchObject({ id: "777", text: "from syndication", source: "syndication" });
    expect(headerCancelled).toBe(true);
    expect(streamCancelled).toBe(true);

    expect(
      (
        await Effect.runPromise(
          makeXHydrator({
            fetchImpl: respond((url) => {
              if (url.startsWith(FX_STATUS)) return new Response("not-json", { status: 200 });
              if (url.startsWith(VX)) return new Response(null, { status: 200 });
              return Response.json({ id_str: "888", text: "ok" });
            }),
          }).hydrate(ref("888"), { includeThread: false }),
        )
      ).source,
    ).toBe("syndication");
  });
});
