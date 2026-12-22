import { Effect, Schema } from "effect";
import type { Caller, IngestXRequest } from "../domain/api.ts";
import { CardId, isAllowedXUrl, parseTweetRef, type Frame, type TweetRef } from "../domain/board.ts";
import type { Bounds } from "../domain/geo.ts";
import { cardObstacles } from "../domain/placement.ts";
import { CARD_SIZE_POLICY } from "../domain/card-sizing.ts";
import { cardWriteView } from "../domain/views.ts";
import { CaptureService, type XSnapshotImage } from "../ports/capture.ts";
import { BadRequestError } from "../ports/errors.ts";
import { BoardStore, readBoardMeta } from "../ports/board-store.ts";
import { XHydrator, type XPostSnapshot } from "../ports/hydrator.ts";
import { drainUserFeedback, commitAndPublish, requireScope } from "./feedback.ts";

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
const CARD_WIDTH = CARD_SIZE_POLICY["x-post"].w;
/** Reader-only posts (no shot) auto-fit their text inside the x-post envelope. */
const FALLBACK_SIZE = { w: CARD_WIDTH, h: CARD_SIZE_POLICY["x-post"].seedH, heightMode: "auto" } as const;

/** Card height follows the shot's aspect ratio, clamped so tall threads stay readable on the floor. */
const sizeFor = (shot: XSnapshotImage | null): Pick<Frame, "w" | "h" | "heightMode"> =>
  shot === null
    ? FALLBACK_SIZE
    : {
        w: CARD_WIDTH,
        h: Math.min(
          CARD_SIZE_POLICY["x-post"].maxH,
          Math.max(240, Math.round((CARD_WIDTH * shot.height) / shot.width)),
        ),
        heightMode: "fixed",
      };

/** New posts land right of the rightmost card or drawing. */
export const placeNewCard = (obstacles: ReadonlyArray<Bounds>, shot: XSnapshotImage | null): Frame => {
  const size = sizeFor(shot);
  if (obstacles.length === 0) return { x: 60, y: 60, ...size, zIndex: 0 };
  const maxRight = Math.max(...obstacles.map((b) => b.x + b.w));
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
  const store = yield* BoardStore;
  const capture = yield* CaptureService;
  const board = yield* readBoardMeta(store);
  const captureUrl = isAllowedXUrl(hydrated.url) ? hydrated.url : `https://x.com/i/status/${hydrated.id}`;
  const shot = yield* capture.captureXPost(hydrated.id, captureUrl, board.palette);
  const post = withShot(hydrated, shot);
  const id = Schema.decodeSync(CardId)(`x-${post.id}`);
  const content = JSON.stringify(post, null, 2);
  const current = yield* store.getCard(id);
  if (current?.content === content) return current;
  return yield* commitAndPublish(
    store.commitCard,
    [
      {
        id,
        kind: "x-post",
        title: cardTitle(post),
        content,
        baseVersion: current?.baseVersion ?? null,
        frame: undefined,
        placement: (latest) => placeNewCard(cardObstacles(latest), shot),
        edges: undefined,
        message: `ingest ${post.url}`,
        author: caller.instance,
        idempotencyKey: `${req.idempotencyKey}:${post.id}`,
        request: { post: post.id, includeThreads: req.includeThreads ?? false },
      },
    ],
    "card.written",
    caller,
    (card) => ({ seq: card.seq, cardId: id, markId: null }),
  );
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
