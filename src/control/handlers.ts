import { Context, Effect, Predicate, Schema, Stream } from "effect";
import {
  DESIGN_GUIDE_MARKDOWN,
  withOrigin,
  registrationOf,
  type Caller,
  type DeskApiHandlers,
  type EventReplay,
  type WebhookRecord,
  type WebhookRegistration,
  type WebhookView,
} from "../domain/api.ts";
import { DEFAULT_BOARD_ID } from "../domain/workspace.ts";
import { CardId } from "../domain/board-ids.ts";
import { GUIDE_REQUIRED, HOUSE_STYLE_CARD_ID, makeGuideReads } from "../domain/house-style.ts";
import { AuthStore, type AuthHandlers } from "../ports/auth.ts";
import { CaptureService } from "../ports/capture.ts";
import { EventBus } from "../ports/events.ts";
import { ForbiddenError } from "../ports/errors.ts";
import { BoardStore, readBoardMeta, type BoardStoreShape } from "../ports/board-store.ts";
import { annotateBoard } from "./annotate.ts";
import { approveAgent, enrollAgent, listAgentGrants, pollAgentEnrollment, revokeAgent } from "./auth.ts";
import { connectCards, drawCanvas, focusViewport, mutateCanvas, readAnnotations, setHumanCanvas } from "./canvas.ts";
import { explainWithPen } from "./pen.ts";
import { deleteCard, editCard, forkCard, placeCard, revertCard, sendTestCard, setPalette, writeCard } from "./cards.ts";
import {
  getBoardSnapshot,
  getCardContentAt,
  getCardHistory,
  getCardPng,
  inspectCardLayout,
  getCardPngInputs,
  readCard,
  readCards,
  readMarkdownBlocks,
} from "./card-reads.ts";
import { requireScope } from "./feedback.ts";
import { getBoardHistory, restoreBoard } from "./history.ts";
import { ackMark, getCanvasShot, getMarkCropPng, resolveMark, updateMark } from "./marks.ts";
import { createInstances } from "./instances.ts";
import { createMark } from "./create-mark.ts";
import { listMarks } from "./mark-pages.ts";
import { submitFeedback, waitForFeedback } from "./submit-feedback.ts";
import { readReservations, updateReservation } from "./reservations.ts";
import { readTrace, syncTrace } from "./trace.ts";

export type DeskPorts = BoardStore | CaptureService | AuthStore | EventBus;

type HealthStatus = Awaited<ReturnType<DeskApiHandlers["health"]>>;

export interface DeskApiHandlerOptions {
  readonly getHeldConnections: () => number;
}

const health = Effect.fn(function* (heldConnections: number) {
  const store = yield* BoardStore;
  const capture = yield* CaptureService;
  const board = yield* readBoardMeta(store);
  const status: HealthStatus = {
    status: "ok",
    head: board.head,
    seq: board.seq,
    palette: board.palette,
    capture: yield* capture.status(),
    heldConnections,
  };
  return status;
});

const HOUSE_STYLE_CARD = Schema.decodeSync(CardId)(HOUSE_STYLE_CARD_ID);

export const makeDesignGuide = (main: BoardStoreShape) => {
  const reads = makeGuideReads();
  return {
    read: Effect.fn(function* (caller: Caller | undefined, origin?: string) {
      const guide = origin === undefined ? DESIGN_GUIDE_MARKDOWN : withOrigin(DESIGN_GUIDE_MARKDOWN, origin);
      if (caller === undefined) return { markdown: guide };
      yield* requireScope(caller, "read");
      return { markdown: reads.read(guide, caller, yield* main.getCard(HOUSE_STYLE_CARD)) };
    }),
    check: Effect.fn(function* (caller: Caller) {
      if (caller.kind === "agent" && reads.required(caller, yield* main.getCard(HOUSE_STYLE_CARD)))
        return yield* new ForbiddenError({ message: GUIDE_REQUIRED });
    }),
  };
};

const subscribeEvents = (since: number, caller: Caller, includeSelf = false) =>
  Stream.unwrap(
    Effect.andThen(
      requireScope(caller, "read"),
      Effect.map(Effect.service(EventBus), (bus) => bus.subscribe(since, includeSelf ? null : caller.instance)),
    ),
  );

const replayEvents = Effect.fn(function* (since: number, caller: Caller, mode?: "reviews") {
  yield* requireScope(caller, "read");
  const bus = yield* EventBus;
  const replay = yield* bus.replay(since, mode);
  if (caller.kind === "human") return replay;
  const events = replay.events.filter((event) => event.instance !== caller.instance);
  return { ...replay, events } satisfies EventReplay;
});

const webhookView = ({ bearerToken: _token, ...view }: WebhookRecord): WebhookView => view;

const registerWebhook = Effect.fn(function* (reg: WebhookRegistration, caller: Caller) {
  yield* requireScope(caller, "webhooks");
  const bus = yield* EventBus;
  return webhookView(yield* bus.registerWebhook(reg, caller.instance));
});

const deleteWebhook = Effect.fn(function* (id: string, caller: Caller) {
  yield* requireScope(caller, "webhooks");
  const bus = yield* EventBus;
  return { deleted: yield* bus.deleteWebhook(id, caller.instance) };
});

export const makeDeskApiHandlers = (
  opts: DeskApiHandlerOptions,
  sharedGuide?: ReturnType<typeof makeDesignGuide>,
  boardId = DEFAULT_BOARD_ID,
): Effect.Effect<DeskApiHandlers, never, DeskPorts> =>
  Effect.map(Effect.context<DeskPorts>(), (context) => {
    const run = Effect.runPromiseWith(context);
    const guide = sharedGuide ?? makeDesignGuide(Context.get(context, BoardStore));
    const publish = <A, E>(caller: Caller, write: Effect.Effect<A, E, DeskPorts>) =>
      run(Effect.andThen(guide.check(caller), write));
    return {
      health: () => run(health(opts.getHeldConnections())),
      designGuide: (caller, origin) => run(guide.read(caller, origin)),
      sendTestCard: (caller) => publish(caller, sendTestCard(caller)),
      snapshot: (query, caller) => run(getBoardSnapshot(query, caller)),
      getMarkdownBlocks: (id, start, caller) => run(readMarkdownBlocks(id, start, caller)),
      getCards: (ids, readOpts, caller) => run(readCards(ids, readOpts, caller)),
      getCard: (id, readOpts, caller) => run(readCard(id, readOpts, caller)),
      inspectCardLayout: (id, options, caller) => run(inspectCardLayout(id, options, caller)),
      getCardPng: (id, view) => run(getCardPng(id, view)),
      getCardPngInputs: (id, view) => run(getCardPngInputs(id, view)),
      putCard: async (id, req, caller, diagnose) => {
        const { content, ...fields } = req;
        const result = Predicate.isString(content)
          ? { view: await publish(caller, writeCard(id, { ...fields, content }, caller)), content }
          : await publish(caller, editCard(id, { ...fields, content }, caller, boardId));
        return diagnose ? diagnose(result.view, { kind: req.kind, content: result.content }) : result.view;
      },
      patchCardFrame: (id, req, caller) => run(placeCard(id, req, caller)),
      cardHistory: (id, query) => run(getCardHistory(id, query)),
      cardContentAt: (id, sha) => run(getCardContentAt(id, sha)),
      revertCard: (req, caller) => publish(caller, revertCard(req, caller)),
      deleteCard: (id, caller) => run(deleteCard(id, caller)),
      forkCard: (req, caller) => publish(caller, forkCard(req, caller)),
      createInstances: (req, caller) => publish(caller, createInstances(req, caller)),
      connectCards: (req, caller) => run(connectCards(req, caller)),
      drawCanvas: (req, caller) => publish(caller, drawCanvas(req, caller)),
      focusViewport: (req, caller) => run(focusViewport(req, caller)),
      explainWithPen: (req, caller) => run(explainWithPen(req, caller)),
      listMarks: (query, caller) => run(listMarks(query, caller)),
      waitForFeedback: (waitSeconds, caller, signal) => run(waitForFeedback(waitSeconds, caller), { signal }),
      getCanvasShot: (bounds, caller) => run(getCanvasShot(bounds, caller)),
      getMarkCropPng: (id) => run(getMarkCropPng(id)),
      createMark: (req, caller) => run(createMark(req, caller)),
      updateMark: (id, req, caller) => run(updateMark(id, req, caller)),
      ackMark: (id, req, caller) => run(ackMark(id, req, caller)),
      resolveMark: (id, caller) => run(resolveMark(id, caller)),
      submitFeedback: (req, caller) => run(submitFeedback(req, caller)),
      setPalette: (req, caller) => run(setPalette(req, caller)),
      setCanvas: (req, caller) => run(setHumanCanvas(req, caller)),
      mutateCanvas: (req, caller) => publish(caller, mutateCanvas(req, caller)),
      annotate: (req, caller) => publish(caller, annotateBoard(req, caller)),
      readAnnotations: (query, caller) => run(readAnnotations(query, caller)),
      boardHistory: (query, caller) => run(getBoardHistory(query, caller)),
      restoreBoard: (req, caller) => run(restoreBoard(req, caller)),
      readTrace: (query, caller) => run(readTrace(query, caller)),
      syncTrace: (req, caller) => run(syncTrace(req, caller)),
      reservations: (caller) => run(readReservations(caller)),
      reserve: (req, caller) => run(updateReservation(req, caller)),
      subscribeEvents: (since, caller, opts) =>
        Stream.toAsyncIterable(Stream.provideContext(subscribeEvents(since, caller, opts?.includeSelf), context)),
      replayEvents: (since, caller, mode) => run(replayEvents(since, caller, mode)),
      registerWebhook: (req, caller) => run(registerWebhook(registrationOf(req), caller)),
      subscribeWebhook: (reg, caller) => run(registerWebhook(reg, caller)),
      deleteWebhook: (id, caller) => run(deleteWebhook(id, caller)),
    };
  });

export const makeAuthHandlers: Effect.Effect<AuthHandlers, never, AuthStore> = Effect.map(
  Effect.context<AuthStore>(),
  (context) => {
    const run = Effect.runPromiseWith(context);
    const auth = Context.get(context, AuthStore);
    return {
      pending: () => run(auth.pending()),
      deny: (code) => run(auth.deny(code)),
      enroll: (req) => run(enrollAgent(req)),
      pollEnrollment: (enrollmentId, waitSeconds, signal) =>
        run(pollAgentEnrollment(enrollmentId, waitSeconds), { signal }),
      approve: (req, caller) => run(approveAgent(req, caller)),
      approveOAuth: (deliveryId, req, approver) => run(auth.approveOAuth(deliveryId, req, approver)),
      issue: (req, approver) => run(auth.issue(req, approver)),
      revoke: (req, caller) => run(revokeAgent(req, caller)),
      listGrants: (caller) => run(listAgentGrants(caller)),
      verifyBearer: (token, oauthMcp) => run(auth.verifyBearer(token, oauthMcp)),
      whois: (ip, proxyLogin, viaServeSocket) => run(auth.whois(ip, proxyLogin, viaServeSocket)),
    };
  },
);
