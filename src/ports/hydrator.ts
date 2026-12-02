import { Context, type Effect } from "effect";
import type { TweetId, TweetRef } from "../domain/board.ts";
import type { NotFoundError, UnavailableError } from "./errors.ts";

export interface XThreadPost {
  readonly id: TweetId;
  readonly authorHandle: string | null;
  readonly text: string;
}

/** One photo or playable video; `url` is the mp4 for videos and `poster` its thumbnail. */
export interface XMediaItem {
  readonly type: "photo" | "video";
  readonly url: string;
  readonly poster?: string;
}

/** Normalized X post or article, stored as `.board/cards/<id>.x.json`. */
export interface XPostSnapshot {
  readonly id: TweetId;
  readonly url: string;
  readonly authorHandle: string | null;
  readonly authorName: string | null;
  readonly createdAt: string | null;
  readonly text: string | null;
  readonly articleTitle: string | null;
  readonly articleMarkdown: string | null;
  readonly quoteText: string | null;
  readonly mediaUrls: ReadonlyArray<string>;
  /** Typed media from FxTwitter v2 `media.all`; absent from other providers. */
  readonly media?: ReadonlyArray<XMediaItem>;
  readonly thread: ReadonlyArray<XThreadPost>;
  readonly source: "fxtwitter" | "vxtwitter" | "syndication";
  /** `/a/x-<id>.png`: the signed-in 2x X.com screenshot, set at ingest when capture succeeds. */
  readonly snapshotUrl?: string;
  readonly snapshotWidth?: number;
  readonly snapshotHeight?: number;
}

/** FxTwitter v2 with vxtwitter and syndication fallbacks. */
export interface XHydratorShape {
  readonly hydrate: (
    ref: TweetRef,
    opts: { readonly includeThread: boolean },
  ) => Effect.Effect<XPostSnapshot, NotFoundError | UnavailableError>;
}

export class XHydrator extends Context.Service<XHydrator, XHydratorShape>()("draugh/ports/hydrator/XHydrator") {}
