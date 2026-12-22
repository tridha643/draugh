import { Context, type Effect } from "effect";
import type { TweetId, TweetRef } from "../domain/tweet-ref.ts";
import type { NotFoundError, UnavailableError } from "./errors.ts";

export interface XThreadPost {
  readonly id: TweetId;
  readonly authorHandle: string | null;
  readonly text: string;
}

export interface XMediaItem {
  readonly type: "photo" | "video";
  readonly url: string;
  readonly poster?: string;
}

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
  readonly media?: ReadonlyArray<XMediaItem>;
  readonly thread: ReadonlyArray<XThreadPost>;
  readonly source: "fxtwitter" | "vxtwitter" | "syndication";
  readonly snapshotUrl?: string;
  readonly snapshotWidth?: number;
  readonly snapshotHeight?: number;
}

export interface XHydratorShape {
  readonly hydrate: (
    ref: TweetRef,
    opts: { readonly includeThread: boolean },
  ) => Effect.Effect<XPostSnapshot, NotFoundError | UnavailableError>;
}

export class XHydrator extends Context.Service<XHydrator, XHydratorShape>()("draugh/ports/hydrator/XHydrator") {}
