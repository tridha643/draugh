import { Effect, Schema } from "effect";
import type { Caller, IngestXRequest } from "../domain/api.ts";
import { CardId, parseTweetRef, type CardRecord, type Frame, type TweetRef } from "../domain/board.ts";
import { cardWriteView } from "../domain/views.ts";
import { CaptureService, type XSnapshotImage } from "../ports/capture.ts";
import { BadRequestError } from "../ports/errors.ts";
import { GitBoardStore } from "../ports/git-store.ts";
import { XHydrator, type XPostSnapshot } from "../ports/hydrator.ts";
import { drainUserFeedback, publishEvent, requireScope } from "./feedback.ts";

const HYDRATE_CONCURRENCY = 6;

type IngestRequest = typeof IngestXRequest.Type;

interface ParsedRefs {
  readonly valid: ReadonlyArray<TweetRef>;
  readonly invalid: ReadonlyArray<string>;
}

/** Splits raw refs into parsed tweets (deduped by id) and the raw strings that did not parse. */
const parseRefs = (refs: ReadonlyArray<string>): ParsedRefs => {
  const valid = new Map<string, TweetRef>();
  const invalid: string[] = [];
  for (const raw of refs) {
    const ref = parseTweetRef(raw);
    if (ref === null) invalid.push(raw);
    else valid.set(ref.id, ref);
  }
  return { valid: [...valid.values()], invalid };
};

const noValidRefs = (refs: ReadonlyArray<string>): BadRequestError =>
  new BadRequestError({
    message: "Not a valid x.com URL or numeric tweet id. Pass https://x.com/<user>/status/<id> or the bare id.",
    issues: refs.map((raw, index) => ({
      path: `refs[${index}]`,
      message: `not an x.com status URL or tweet id: ${raw}`,
    })),
  });

const PLACE_GAP = 32;
const CARD_WIDTH = 440;
const FALLBACK_SIZE = { w: 420, h: 300 } as const;

/** Card height follows the shot's aspect ratio, clamped so tall threads stay readable on the floor. */
const sizeFor = (shot: XSnapshotImage | null): { readonly w: number; readonly h: number } =>
  shot === null
    ? FALLBACK_SIZE
    : { w: CARD_WIDTH, h: Math.min(560, Math.max(240, Math.round((CARD_WIDTH * shot.height) / shot.width))) };

/** New cards land right of the rightmost card instead of stacking on the origin. */
export const placeNewCard = (cards: ReadonlyArray<CardRecord>, shot: XSnapshotImage | null): Frame => {
  const size = sizeFor(shot);
  if (cards.length === 0) return { x: 60, y: 60, ...size, zIndex: 0 };
  const maxRight = Math.max(...cards.map((card) => card.frame.x + card.frame.w));
  return { x: maxRight + PLACE_GAP, y: 40, ...size, zIndex: 0 };
};

const withShot = (post: XPostSnapshot, shot: XSnapshotImage | null): XPostSnapshot =>
  shot === null ? post : { ...post, snapshotUrl: shot.url, snapshotWidth: shot.width, snapshotHeight: shot.height };

const cardTitle = (post: XPostSnapshot): string =>
  post.articleTitle ?? `@${post.authorHandle ?? "unknown"} · ${post.id}`;

/**
 * Commits one hydrated post as `x-<tweetId>` with its 2x X.com shot when capture succeeds; an unchanged re-ingest
 * returns the stored card without a new commit.
 */
const commitPost = Effect.fn(function* (hydrated: XPostSnapshot, req: IngestRequest, caller: Caller) {
  const store = yield* GitBoardStore;
  const capture = yield* CaptureService;
  const board = yield* store.snapshot();
  const shot = yield* capture.captureXPost(hydrated.id, hydrated.url, board.palette);
  const post = withShot(hydrated, shot);
  const id = Schema.decodeSync(CardId)(`x-${post.id}`);
  const content = JSON.stringify(post, null, 2);
  const current = yield* store.getCard(id);
  if (current?.content === content) return current;
  const card = yield* store.commitCard({
    id,
    kind: "x-post",
    title: cardTitle(post),
    content,
    baseVersion: current?.baseVersion ?? null,
    frame: current === null ? placeNewCard(board.cards, shot) : undefined,
    edges: undefined,
    message: `ingest ${post.url}`,
    author: caller.instance,
    idempotencyKey: `${req.idempotencyKey}:${post.id}`,
  });
  yield* publishEvent("card.written", caller, { seq: card.seq, cardId: id, markId: null });
  return card;
});

/** Hydrates every valid ref first, so an X outage fails the call before any card is committed. */
export const ingestXPosts = Effect.fn(function* (req: IngestRequest, caller: Caller) {
  yield* requireScope(caller, "ingest");
  const { valid, invalid } = parseRefs(req.refs);
  if (valid.length === 0) return yield* noValidRefs(req.refs);
  const hydrator = yield* XHydrator;
  const includeThread = req.includeThreads ?? false;
  const posts = yield* Effect.forEach(valid, (ref) => hydrator.hydrate(ref, { includeThread }), {
    concurrency: HYDRATE_CONCURRENCY,
  });
  const cards = yield* Effect.forEach(posts, (post) => commitPost(post, req, caller));
  return {
    cards: cards.map((card) => cardWriteView(card)),
    skippedInvalid: invalid,
    userFeedback: yield* drainUserFeedback(caller),
  };
});
