import { Effect, Schema } from "effect";
import type { Caller, IngestXRequest } from "../domain/api.ts";
import { CardId, parseTweetRef, type TweetRef } from "../domain/board.ts";
import { cardWriteView } from "../domain/views.ts";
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

const cardTitle = (post: XPostSnapshot): string =>
  post.articleTitle ?? `@${post.authorHandle ?? "unknown"} · ${post.id}`;

/** Commits one hydrated post as `x-<tweetId>`; an unchanged re-ingest returns the stored card without a new commit. */
const commitPost = Effect.fn(function* (post: XPostSnapshot, req: IngestRequest, caller: Caller) {
  const store = yield* GitBoardStore;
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
    frame: undefined,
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
