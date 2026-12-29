// Storage primitives for Draugh boards and workspaces backed by one SQLite Durable Object.
// Keeps the original single-board `BoardStorage` class plus `createWorkspaceStorage` for full
// multi-project, multi-board persistence, revisions, marks, events, auth, and R2 asset LRU tracking.

import { isDeepStrictEqual } from "node:util";
import { Result } from "effect";
import { revisedBaseVersion } from "../../src/adapters/kyber/card-version.ts";
import { approvalTime, hasScope, directGrant, reviewedGrant } from "../../src/adapters/auth/grant.ts";
import { agentToken, createTicket, isEnrollment, isMcpToken, isGrantRequest, MAX_PENDING_ENROLLMENTS } from "../../src/adapters/auth/enrollment.ts";
import { canvasLockProblem, canvasProblem, layoutProblem, withoutOrphans } from "../../src/adapters/cloudflare/canvas-checks.ts";
import {
  newFrames, newPrimitives, newShapes, readableCanvas, settledShapes, strayPatchProblem, workerCanvasEdit, workerCanvasSave, workerDrawing,
} from "../../src/adapters/cloudflare/canvas-edits.ts";
import { makeWorkerGuide } from "../../src/adapters/cloudflare/house-style.ts";
import { edgeProblem } from "../../src/adapters/cloudflare/edges.ts";
import { isBoardId, isNewCardId, workerBoardId, workerForkId, workerProjectId } from "../../src/adapters/cloudflare/ids.ts";
import { workerMarkText } from "../../src/adapters/cloudflare/limits.ts";
import { boardNotFound, listenForReviews } from "../../src/adapters/cloudflare/review-receivers.ts";
import { isWorkerRepin, workerMarkState } from "../../src/adapters/cloudflare/mark-state.ts";
import { workerMarkPage, workerReviewMarks } from "../../src/adapters/cloudflare/mark-pages.ts";

export const DEFAULT_BOARD_ID = "main";
const DEFAULT_PROJECT_ID = "default";
export const PALETTES = ["light", "peach", "black", "night", "claude"];
const CARD_KINDS = ["html", "md", "diff", "shader", "image", "code", "terminal", "json", "trace"];
const storedKind = (kind) => kind === "x-post" ? "json" : kind;
function readStoredBoard(json) {
  const board = JSON.parse(json);
  for (const card of board.cards) card.kind = storedKind(card.kind);
  return Object.assign(board, readableCanvas(board));
}
/** Workers deployed before reviews had their own event name saved them as `feedback.submitted`. */
function readStoredEvent(json) {
  const event = JSON.parse(json);
  return event.type === "feedback.submitted" ? { ...event, type: "review.submitted" } : event;
}
const EVENT_RETENTION_LIMIT = 2000;
const SNAPSHOT_RETENTION_LIMIT = 250;
const WELCOME_HTML =
  '<main style="padding:20px;font-family:var(--font-sans)"><h2>Draugh on Cloudflare</h2><p>Backed by Workers, SQLite Durable Objects, and R2.</p></main>';

/** Minimal single-board atomic storage helper retained for direct unit tests. */
export class BoardStorage {
  constructor(storage) {
    this.storage = storage;
    storage.sql.exec(`CREATE TABLE IF NOT EXISTS board_state (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      seq INTEGER NOT NULL,
      state TEXT NOT NULL
    )`);
    storage.sql.exec(`CREATE TABLE IF NOT EXISTS board_history (
      seq INTEGER PRIMARY KEY,
      state TEXT NOT NULL
    )`);
  }

  read() {
    const row = [...this.storage.sql.exec("SELECT seq, state FROM board_state WHERE singleton = 1")][0];
    return row ? { seq: row.seq, state: JSON.parse(row.state) } : null;
  }

  // A failed transaction leaves both the current board and its history untouched.
  commit(expectedSeq, state) {
    return this.storage.transactionSync(() => {
      const current = this.read();
      const actual = current?.seq ?? 0;
      if (expectedSeq !== actual) return { ok: false, seq: actual };
      const seq = actual + 1;
      const encoded = JSON.stringify(state);
      this.storage.sql.exec(
        "INSERT INTO board_state (singleton, seq, state) VALUES (1, ?, ?) ON CONFLICT(singleton) DO UPDATE SET seq = excluded.seq, state = excluded.state",
        seq,
        encoded,
      );
      this.storage.sql.exec("INSERT INTO board_history (seq, state) VALUES (?, ?)", seq, encoded);
      return { ok: true, seq };
    });
  }

  history(seq) {
    const row = [...this.storage.sql.exec("SELECT state FROM board_history WHERE seq = ?", seq)][0];
    return row ? JSON.parse(row.state) : null;
  }
}

export class StorageError extends Error {
  constructor(status, code, message, details = undefined) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/** The main server's human-only rules, checked here because HTTP and MCP both end in the store. */
export function requireHuman(caller) {
  if (caller?.kind !== "human") throw new StorageError(403, "forbidden", "human owner access required");
}

/** Humans edit and resolve any mark; an agent only the notes it wrote itself. */
function requireEditor(mark, caller) {
  if (caller.kind === "human" || (mark.authorKind === "agent" && mark.author === caller.instance)) return;
  throw new StorageError(403, "forbidden", `only humans may change mark ${mark.id}; agents may change only their own notes`);
}

const enc = new TextEncoder();

export async function sha256Hex(input) {
  const bytes = typeof input === "string" ? enc.encode(input) : input;
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function syncShortSha(text) {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b1;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}

function boardName(raw) {
  const name = String(raw ?? "").trim();
  if (!name) throw new StorageError(400, "bad_request", "board name is required");
  return name;
}

// Older versions took capitals and dots, so ids already saved can have them.
function isSavedId(raw) {
  return typeof raw === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(raw);
}

function emptyBoardState(palette = "night") {
  return {
    head: null,
    seq: 0,
    palette: PALETTES.includes(palette) ? palette : "night",
    cards: [],
    edges: [],
    marks: [],
    agentPrimitives: [],
    canvasShapes: [],
    canvasFrames: [],
  };
}

function clampDim(val, min, fallback) {
  return Number.isFinite(val) ? Math.max(min, val) : fallback;
}

function heightModeField(mode) {
  return mode === "auto" || mode === "fixed" ? { heightMode: mode } : {};
}

function defaultFrameFor(board, requested) {
  if (!requested || typeof requested !== "object") {
    const col = board.cards.length % 3;
    const row = Math.floor(board.cards.length / 3);
    return { x: col * 700, y: row * 540, w: 640, h: 480, zIndex: board.cards.length, heightMode: "auto" };
  }
  return {
    x: Number.isFinite(requested.x) ? requested.x : 0,
    y: Number.isFinite(requested.y) ? requested.y : 0,
    w: clampDim(requested.w, 120, 640),
    h: clampDim(requested.h, 80, 480),
    zIndex: Number.isInteger(requested.zIndex) ? requested.zIndex : board.cards.length,
    ...heightModeField(requested.heightMode),
  };
}

// A reply moves a mark's seq, so delivery follows the seq of the last human change instead.
const markFeedbackSeq = (mark) => mark.feedbackSeq ?? mark.seq;

/** The highest mark number this board has used. A restore brings back older marks but keeps `markCounter`. */
function lastMarkNumber({ marks, markCounter = 0 }) {
  return Math.max(markCounter, ...marks.map((m) => Number(/^m(\d+)$/.exec(m.id)?.[1] ?? 0)));
}

function collectSeenBy(replies) {
  const seenBy = {};
  for (const r of replies) {
    if (r.instance && r.status) seenBy[r.instance] = r.status;
  }
  return seenBy;
}

function optionalMarkFields(mark, textReplies) {
  const extra = {};
  for (const key of ["tone", "noteSize", "cardRev", "view", "lineRange", "submittedAt"]) {
    if (mark[key] !== undefined && mark[key] !== "") extra[key] = mark[key];
  }
  if (textReplies.length > 0) {
    extra.latestReply = textReplies[textReplies.length - 1];
    extra.replies = textReplies;
  }
  for (const key of ["strokes", "shapes"]) {
    if (Array.isArray(mark[key]) && mark[key].length > 0) extra[key] = mark[key];
  }
  return extra;
}

function listLen(v) {
  return Array.isArray(v) ? v.length : 0;
}

function findRetriedMark(state, { idempotencyKey }, caller) {
  return idempotencyKey && state.marks.find((m) => m.idempotencyKey === idempotencyKey && m.author === caller.instance);
}

function feedbackKey(header, body) {
  const key = header ?? body?.idempotencyKey;
  if (key !== undefined && (typeof key !== "string" || !key.length || key.length > 128)) {
    throw new StorageError(400, "bad_request", "invalid idempotency key");
  }
  return key;
}

function markSummary(mark) {
  const replies = Array.isArray(mark.replies) ? mark.replies : [];
  const textReplies = replies.filter((r) => typeof r.body === "string" && r.body.trim() !== "");
  const text = typeof mark.text === "string" ? mark.text : "";
  return {
    id: mark.id,
    seq: mark.seq,
    status: mark.status || "open",
    author: mark.author || "owner@cloudflare",
    authorKind: mark.authorKind === "agent" ? "agent" : "human",
    ...workerMarkText(text),
    target: { ...mark.target, cardId: markCardId(mark.target) },
    anchor: mark.anchor || { x: 0, y: 0 },
    strokeCount: listLen(mark.strokes),
    shapeCount: listLen(mark.shapes),
    seenBy: collectSeenBy(replies),
    replyCount: textReplies.length,
    cropUrl: `/v1/marks/${encodeURIComponent(mark.id)}/crop.png`,
    createdAt: mark.createdAt,
    resolvedAt: mark.resolvedAt || null,
    ...optionalMarkFields(mark, textReplies),
  };
}

function seedRegistry() {
  const now = new Date().toISOString();
  return {
    projects: [{ id: DEFAULT_PROJECT_ID, name: "Default", createdAt: now }],
    boards: [{ id: DEFAULT_BOARD_ID, projectId: DEFAULT_PROJECT_ID, name: "Main", settled: false, createdAt: now }],
    palette: "night",
  };
}

function initWorkspaceSchema(sql) {
  const hasColumn = (table, name) => [...sql.exec(`PRAGMA table_info(${table})`)].some((col) => col.name === name);
  // Requests last ten minutes, so an upgrade replaces the table. Agents ask again.
  if (!hasColumn("auth_enrollments", "approved_by")) sql.exec("DROP TABLE IF EXISTS auth_enrollments");
  const statements = [
    `CREATE TABLE IF NOT EXISTS workspace_meta (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), registry TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS boards (board_id TEXT PRIMARY KEY, seq INTEGER NOT NULL, head TEXT, palette TEXT NOT NULL, state TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS board_snapshots (board_id TEXT NOT NULL, seq INTEGER NOT NULL, sha TEXT NOT NULL, at TEXT NOT NULL, author TEXT NOT NULL, message TEXT NOT NULL, state TEXT NOT NULL, PRIMARY KEY (board_id, seq))`,
    `CREATE TABLE IF NOT EXISTS card_revisions (board_id TEXT NOT NULL, card_id TEXT NOT NULL, rev INTEGER NOT NULL, sha TEXT NOT NULL, at TEXT NOT NULL, author TEXT NOT NULL, message TEXT NOT NULL, title TEXT NOT NULL, kind TEXT NOT NULL, content TEXT NOT NULL, PRIMARY KEY (board_id, card_id, rev))`,
    `CREATE TABLE IF NOT EXISTS idempotency_keys (board_id TEXT NOT NULL, author TEXT NOT NULL, idem_key TEXT NOT NULL, fingerprint TEXT NOT NULL, result TEXT NOT NULL, PRIMARY KEY (board_id, author, idem_key))`,
    `CREATE TABLE IF NOT EXISTS board_events (board_id TEXT NOT NULL, seq INTEGER NOT NULL, event TEXT NOT NULL, PRIMARY KEY (board_id, seq))`,
    `CREATE TABLE IF NOT EXISTS board_traces (board_id TEXT PRIMARY KEY, steps TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS feedback_cursors (board_id TEXT NOT NULL, instance TEXT NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY (board_id, instance))`,
    `CREATE TABLE IF NOT EXISTS review_receivers (board_id TEXT PRIMARY KEY, receiver TEXT NOT NULL, seq INTEGER NOT NULL, seen_at INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS auth_grants (instance TEXT PRIMARY KEY, token_hash TEXT NOT NULL, scopes TEXT NOT NULL, approved_by TEXT NOT NULL, approved_at TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS auth_enrollments (enrollment_id TEXT PRIMARY KEY, user_code TEXT NOT NULL UNIQUE, instance TEXT NOT NULL, scopes TEXT NOT NULL, host TEXT NOT NULL, status TEXT NOT NULL, approved_by TEXT, expires_at TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS asset_index (name TEXT PRIMARY KEY, mime TEXT NOT NULL, size INTEGER NOT NULL, created_at INTEGER NOT NULL, accessed_at INTEGER NOT NULL)`,
  ];
  for (const stmt of statements) sql.exec(stmt);
  if (!hasColumn("auth_grants", "api_only")) {
    sql.exec("ALTER TABLE auth_grants ADD COLUMN api_only INTEGER NOT NULL DEFAULT 0");
  }
}

function makeEvent(type, seq, now, caller, boardId, extra = {}) {
  return {
    seq,
    type,
    at: now,
    instance: caller.instance,
    authorKind: caller.kind,
    boardId,
    cardId: null,
    markId: null,
    ...extra,
  };
}

function applyFramePatch(current, rawPatch) {
  const patch = rawPatch ?? {};
  const frame = { ...current };
  if (Number.isFinite(patch.x)) frame.x = patch.x;
  if (Number.isFinite(patch.y)) frame.y = patch.y;
  if (Number.isFinite(patch.w)) frame.w = Math.max(120, patch.w);
  if (Number.isFinite(patch.h)) {
    frame.h = Math.max(80, patch.h);
    if (patch.heightMode === undefined) frame.heightMode = "fixed";
  }
  if (Number.isInteger(patch.zIndex)) frame.zIndex = patch.zIndex;
  Object.assign(frame, heightModeField(patch.heightMode));
  return frame;
}

function applyAutoFit(frame, autoFitHeight) {
  if (!Number.isFinite(autoFitHeight) || frame.heightMode === "fixed") return false;
  const clamped = Math.max(120, Math.min(2400, Math.round(autoFitHeight)));
  if (Math.abs(clamped - frame.h) < 4) return "noop";
  frame.h = clamped;
  return true;
}

function pickCardMeta(body, existing) {
  const out = {};
  const kits = Array.isArray(body.kits) ? body.kits : existing?.kits;
  const meta = body.meta && typeof body.meta === "object" ? body.meta : existing?.meta;
  if (kits) out.kits = kits;
  if (meta) out.meta = meta;
  return out;
}

function buildCardRecord(cardId, body, existing, baseVersion, rev, frame, nextSeq, now, author) {
  const rawTitle = typeof body.title === "string" ? body.title.trim() : "";
  const record = {
    id: cardId,
    kind: body.kind || "html",
    title: rawTitle || existing?.title || cardId,
    content: typeof body.content === "string" ? body.content : "",
    frame,
    baseVersion,
    rev,
    seq: nextSeq,
    author,
    updatedAt: now,
    ...pickCardMeta(body, existing),
  };
  record.baseVersion = cardVersion(revisedBaseVersion(existing, record, existing?.content === record.content));
  return record;
}

// Existing Worker cards store the digest without the CLI's sha256 prefix.
function cardVersion(value) {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value) ? "sha256:" + value : value;
}

/** A null baseVersion means the card must not exist yet. */
function checkPrecondition(baseVersion, existing) {
  const currentBaseVersion = cardVersion(existing?.baseVersion ?? null);
  if (baseVersion === undefined || cardVersion(baseVersion) === currentBaseVersion) return;
  throw new StorageError(409, "conflict", baseVersion === null ? "card already exists" : "stale baseVersion", { currentBaseVersion, currentRev: existing?.rev });
}

function checkEdges(existing, added) {
  const problem = edgeProblem(existing, added);
  if (problem) throw new StorageError(400, "bad_request", problem);
}

function replaceCardEdges(state, cardId, edges) {
  if (!Array.isArray(edges)) return;
  const next = edges.filter((e) => e && typeof e.from === "string" && typeof e.to === "string");
  state.edges = state.edges.filter((e) => e.to !== cardId);
  checkEdges(state.edges, next);
  state.edges.push(...next);
}

function countOpenMarksByCard(marks) {
  const counts = new Map();
  for (const m of marks) {
    if (m.status === "open" && m.authorKind !== "agent" && m.target?.cardId) {
      counts.set(m.target.cardId, (counts.get(m.target.cardId) ?? 0) + 1);
    }
  }
  return counts;
}

function renderCardUrl(sandboxOrigin, boardId, cardId, signRenderToken) {
  const params = new URLSearchParams();
  if (boardId !== DEFAULT_BOARD_ID) params.set("board", boardId);
  if (signRenderToken) params.set("rt", signRenderToken(boardId, cardId));
  const qs = params.toString();
  return `${sandboxOrigin}/s/${encodeURIComponent(cardId)}${qs ? `?${qs}` : ""}`;
}

function upsertMapItems(items, removals, additions) {
  const map = new Map(items.map((item) => [item.id, item]));
  for (const id of Array.isArray(removals) ? removals : []) map.delete(id);
  for (const item of Array.isArray(additions) ? additions : []) {
    if (item && typeof item.id === "string") map.set(item.id, item);
  }
  return [...map.values()];
}

/** Like `changeItems` in src/control/canvas-edit.ts: an item missing from `order` stays right after the one it followed. */
function changeItems(items, upserts, deleteIds, order = []) {
  const rank = new Map(order.map((id, index) => [id, index]));
  let last = -1;
  return upsertMapItems(items, deleteIds, upserts)
    .map((item) => ({ item, rank: (last = rank.get(item.id) ?? last) }))
    .sort((a, b) => a.rank - b.rank)
    .map(({ item }) => item);
}

/** Saved items can be missing any of these, or hold something else there. Those parts stay as they are. */
function movedItem(item, { dx = 0, dy = 0 }) {
  const by = (value, delta) => (Number.isFinite(value) ? value + delta : value);
  const shift = (point) => (point ? { ...point, x: by(point.x, dx), y: by(point.y, dy) } : point);
  const moved = { ...item };
  for (const key of ["x", "x1", "x2"]) if (key in item) moved[key] = by(item[key], dx);
  for (const key of ["y", "y1", "y2"]) if (key in item) moved[key] = by(item[key], dy);
  if (item.curve) moved.curve = shift(item.curve);
  if (Array.isArray(item.waypoints)) moved.waypoints = item.waypoints.map(shift);
  if (Array.isArray(item.points)) moved.points = item.points.map((point) => (Array.isArray(point) ? [by(point[0], dx), by(point[1], dy), ...point.slice(2)] : point));
  return moved;
}

/** Moving an end of an arrow detaches it, new text drops its old styling, and null clears a field. */
function patchedItem(item, { id: _id, dx, dy, ...fields }) {
  const sets = (...keys) => keys.some((key) => fields[key] !== undefined);
  const moves = dx !== undefined || dy !== undefined;
  const next = {
    ...movedItem(item, { dx, dy }),
    ...(moves || sets("x1", "y1") ? { startBinding: null } : {}),
    ...(moves || sets("x2", "y2") ? { endBinding: null } : {}),
    ...(sets("text", "label") ? { richText: null } : {}),
    ...fields,
  };
  return Object.fromEntries(Object.entries(next).filter(([, value]) => value !== null));
}

function patchItems(items, patches = [], noun) {
  const byId = new Map(items.map((item) => [item.id, item]));
  const missing = patches.filter((patch) => !byId.has(patch.id)).map((patch) => patch.id);
  if (missing.length) throw new StorageError(404, "not_found", `${noun} ${missing.join(", ")} not found`);
  for (const patch of patches) {
    const item = byId.get(patch.id);
    // Frames have no kind, so this only ever refuses a shape.
    refuseCanvas(strayPatchProblem(item, patch));
    byId.set(patch.id, patchedItem(item, patch));
  }
  return [...byId.values()];
}

/** How far the patches move each item, and each group with a moved item. */
function patchMoves(items, patches = []) {
  const byItem = new Map();
  for (const { id, dx, dy } of patches) {
    if (dx === undefined && dy === undefined) continue;
    const earlier = byItem.get(id) ?? { dx: 0, dy: 0 };
    byItem.set(id, { dx: earlier.dx + (dx ?? 0), dy: earlier.dy + (dy ?? 0) });
  }
  const byGroup = items.filter((item) => item.groupId && byItem.has(item.id)).map((item) => [item.groupId, byItem.get(item.id)]);
  return { byItem, byGroup };
}

/** Moves whatever sits in a moved frame or group along with it. */
function carryContents(frames, shapes, framePatches, shapePatches) {
  const frameMoves = patchMoves(frames, framePatches);
  const shapeMoves = patchMoves(shapes, shapePatches);
  const groupMoves = new Map([...shapeMoves.byGroup, ...frameMoves.byGroup]);
  const framesById = new Map(frames.map((frame) => [frame.id, frame]));
  const carriedBy = (item, seen = new Set()) => {
    if (groupMoves.has(item.groupId)) return groupMoves.get(item.groupId);
    const parent = framesById.get(item.parentId);
    return parent && !seen.has(parent) ? (frameMoves.byItem.get(parent.id) ?? carriedBy(parent, seen.add(parent))) : null;
  };
  const carry = (items, moves) => items.map((item) => {
    const move = moves.has(item.id) ? null : carriedBy(item);
    return move ? movedItem(item, move) : item;
  });
  return { frames: carry(frames, frameMoves.byItem), shapes: carry(shapes, shapeMoves.byItem) };
}

/** Moves an item out of deleted frames, into the nearest frame around them that is left. Frames can sit in a loop. */
function liftOut(item, deletedParents) {
  const unvisited = new Map(deletedParents);
  let { parentId } = item;
  while (deletedParents.has(parentId)) {
    const outer = unvisited.get(parentId);
    unvisited.delete(parentId);
    parentId = outer;
  }
  return parentId === item.parentId ? item : { ...item, parentId };
}

function refuseCanvas(problem) {
  if (problem !== null) throw new StorageError(400, "bad_request", problem);
}

/** The checks in canvas-edits.ts answer with what they read, or with a sentence that says what is wrong. */
function checkedCanvas(found) {
  if (Result.isFailure(found)) refuseCanvas(found.failure);
  return found.success;
}

/** Like `editCanvas` in src/control/canvas.ts. Boards saved before frames were checked can hold items whose frame is gone. */
function editCanvas(state, edit, caller) {
  const edited = (items, upserts, patches, deletes, noun) =>
    upsertMapItems(patchItems(upsertMapItems(items, [], upserts), patches, noun), deletes, []);
  const before = withoutOrphans(state);
  const frames = edited(before.canvasFrames, newFrames(before.canvasFrames, edit.upsertFrames), edit.patchFrames, edit.deleteFrameIds, "frame");
  const shapes = edited(before.canvasShapes, newShapes(before.canvasShapes, edit.upsertShapes, caller), edit.patchShapes, edit.deleteShapeIds, "shape");
  const kept = new Set(frames.map((frame) => frame.id));
  const deletedParents = new Map(before.canvasFrames.filter((frame) => !kept.has(frame.id)).map((frame) => [frame.id, frame.parentId]));
  const lift = (item) => liftOut(item, deletedParents);
  const arranged = carryContents(frames.map(lift), shapes.map(lift), edit.patchFrames, edit.patchShapes);
  const after = { canvasFrames: arranged.frames, canvasShapes: arranged.shapes };
  refuseCanvas(canvasProblem(after) ?? canvasLockProblem(before, after));
  Object.assign(state, after, { canvasShapes: settledShapes(state.cards, after) });
}

function differences(before, after) {
  const prior = new Map(before.map((item) => [item.id, item]));
  const kept = new Set(after.map((item) => item.id));
  return {
    changed: after.filter((item) => !isDeepStrictEqual(prior.get(item.id), item)),
    deleted: [...prior.keys()].filter((id) => !kept.has(id)),
  };
}

function updateAgentPrimitivesList(current, { action, primitives, ids, replaces }, caller) {
  if (action === "clear") return ids === undefined ? [] : upsertMapItems(current, ids, []);
  const kept = replaces ? [] : current;
  return upsertMapItems(kept, [], newPrimitives(kept, primitives, caller));
}

function markCardId(target) {
  const ref = target?.ref;
  if (ref) return ref.kind === "card" ? ref.id : null;
  return target?.cardId ?? null;
}

function checkedMarkTarget(state, target) {
  const id = markCardId(target);
  if (target.cardId !== undefined && target.cardId !== id) {
    throw new StorageError(400, "bad_request", `target.cardId must be ${JSON.stringify(id)} for a ${target.ref.kind} ref.`);
  }
  if (id === null) return target;
  const card = state.cards.find((item) => item.id === id);
  if (!card) throw new StorageError(404, "not_found", `card ${id} not found on the board.`);
  if (target.cardId !== undefined) return target;
  const { x, y, w, h } = card.frame;
  return { x, y, w, h, ...target, cardId: id };
}

/** Which version of its Card a mark is about, and the values the Card showed then. */
function markState(state, target, shown) {
  const found = workerMarkState(state.cards, target, shown);
  if (typeof found === "string") throw new StorageError(400, "bad_request", found);
  return found;
}

function repinMark(state, mark, rawTarget) {
  const target = checkedMarkTarget(state, rawTarget);
  if (isWorkerRepin(mark.target, target)) {
    const found = markState(state, target);
    delete mark.cardRev;
    delete mark.view;
    Object.assign(mark, found);
  }
  mark.target = target;
}

function detachCardMarks(marks, cardId, seq) {
  for (const mark of marks) {
    if (markCardId(mark.target) !== cardId) continue;
    mark.feedbackSeq = markFeedbackSeq(mark);
    mark.seq = seq;
    const { x, y } = mark.anchor ?? mark.target;
    mark.target = { cardId: null, x, y, w: 0, h: 0 };
  }
}

function requireMarkLength(text) {
  if (typeof text === "string" && workerMarkText(text).textTruncated) throw new StorageError(400, "bad_request", "text is longer than 8,000 characters");
}

function applyMarkPatch(state, mark, body) {
  requireMarkLength(body.text);
  if (typeof body.text === "string") mark.text = body.text;
  if (body.tone !== undefined) mark.tone = body.tone;
  if (body.noteSize === null) delete mark.noteSize;
  else if (body.noteSize !== undefined) mark.noteSize = body.noteSize;
  if (body.anchor && typeof body.anchor === "object") mark.anchor = body.anchor;
  if (body.target && typeof body.target === "object") repinMark(state, mark, body.target);
}

/**
 * Full SQLite-backed Draugh workspace store inside a single Durable Object.
 */
export function createWorkspaceStorage(storage) {
  const { sql } = storage;
  initWorkspaceSchema(sql);

  const queryOne = (q, ...args) => [...sql.exec(q, ...args)][0] ?? null;

  const currentApproval = (instance) => queryOne("SELECT approved_at FROM auth_grants WHERE instance = ?", instance)?.approved_at;

  /** Changing an identity's grant closes its other requests, so none can replace the new one unseen. */
  function retireRequests(instance) {
    return [...sql.exec("UPDATE auth_enrollments SET status = 'denied' WHERE instance = ? AND status IN ('pending', 'approved') RETURNING instance", instance)].length > 0;
  }

  function reviewGrant(body, approver) {
    if (!isGrantRequest(body)) throw new StorageError(400, "bad_request", "Invalid agent token request");
    const current = currentApproval(body.instance);
    const details = directGrant(body, approver, current);
    if (!details) throw new StorageError(409, "conflict", "Reserved identity or grant changed. Refresh before replacing.");
    return { details, current };
  }

  function saveGrant(details, tokenHash, current) {
    const { instance, scopes, approvedBy } = details;
    const approvedAt = approvalTime(Date.now(), current);
    retireRequests(instance);
    sql.exec(
      "INSERT INTO auth_grants (instance, token_hash, scopes, approved_by, approved_at, api_only) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(instance) DO UPDATE SET token_hash = excluded.token_hash, scopes = excluded.scopes, approved_by = excluded.approved_by, approved_at = excluded.approved_at, api_only = excluded.api_only",
      instance,
      tokenHash,
      JSON.stringify(scopes),
      approvedBy,
      approvedAt,
      Number(!!details.apiOnly),
    );
    return { ...details, approvedAt };
  }

  function ensureBoard(boardId, defaultPalette = "night") {
    const row = queryOne("SELECT state FROM boards WHERE board_id = ?", boardId);
    if (row) return readStoredBoard(row.state);
    const state = emptyBoardState(defaultPalette);
    sql.exec("INSERT INTO boards (board_id, seq, head, palette, state) VALUES (?, 0, NULL, ?, ?)", boardId, state.palette, JSON.stringify(state));
    return state;
  }

  function readRegistry() {
    const row = queryOne("SELECT registry FROM workspace_meta WHERE singleton = 1");
    if (row) return JSON.parse(row.registry);
    const seeded = seedRegistry();
    sql.exec("INSERT OR IGNORE INTO workspace_meta (singleton, registry) VALUES (1, ?)", JSON.stringify(seeded));
    ensureBoard(DEFAULT_BOARD_ID, seeded.palette);
    return seeded;
  }

  function writeRegistry(registry) {
    sql.exec("INSERT INTO workspace_meta (singleton, registry) VALUES (1, ?) ON CONFLICT(singleton) DO UPDATE SET registry = excluded.registry", JSON.stringify(registry));
  }

  function getBoardState(boardId = DEFAULT_BOARD_ID) {
    const registry = readRegistry();
    if (!registry.boards.some((b) => b.id === boardId)) {
      throw new StorageError(404, "not_found", `board ${boardId} not found`);
    }
    return ensureBoard(boardId, registry.palette ?? "night");
  }

  function dropBoardTables(boardId) {
    const tables = ["boards", "board_snapshots", "card_revisions", "idempotency_keys", "board_events", "board_traces", "feedback_cursors", "review_receivers"];
    for (const table of tables) sql.exec(`DELETE FROM ${table} WHERE board_id = ?`, boardId);
  }

  function boardMetaSummary(board, defaultPalette) {
    const state = ensureBoard(board.id, defaultPalette);
    const openMarks = state.marks.filter((m) => m.status === "open" && m.authorKind !== "agent").length;
    return { id: board.id, projectId: board.projectId, name: board.name, settled: Boolean(board.settled), cardCount: state.cards.length, openMarks };
  }

  function persistSnapshot(boardId, state, now, author, message, encoded) {
    sql.exec(
      "INSERT OR REPLACE INTO board_snapshots (board_id, seq, sha, at, author, message, state) VALUES (?, ?, ?, ?, ?, ?, ?)",
      boardId,
      state.seq,
      state.head,
      now,
      author,
      message,
      encoded,
    );
    sql.exec("DELETE FROM board_snapshots WHERE board_id = ? AND seq <= ?", boardId, Math.max(0, state.seq - SNAPSHOT_RETENTION_LIMIT));
  }

  function persistEvent(boardId, event) {
    sql.exec("INSERT OR REPLACE INTO board_events (board_id, seq, event) VALUES (?, ?, ?)", boardId, event.seq, JSON.stringify(event));
    sql.exec("DELETE FROM board_events WHERE board_id = ? AND seq <= ?", boardId, Math.max(0, event.seq - EVENT_RETENTION_LIMIT));
  }

  function checkLayout(guard, caller, state) {
    const problem = layoutProblem(guard, caller, state);
    if (problem) throw new StorageError(409, "conflict", problem);
  }

  function commitBoard(boardId, mutate, { author, message, eventOf, recordSnapshot = true }) {
    return storage.transactionSync(() => {
      const state = getBoardState(boardId);
      const now = new Date().toISOString();
      const nextSeq = state.seq + 1;
      const result = mutate(state, nextSeq, now);
      if (result && result.__noop) return { value: result.value, event: null, state };
      state.seq = nextSeq;
      state.head = syncShortSha(`${boardId}:${nextSeq}:${now}:${JSON.stringify(state)}`);
      const encoded = JSON.stringify(state);
      sql.exec("UPDATE boards SET seq = ?, head = ?, palette = ?, state = ? WHERE board_id = ?", state.seq, state.head, state.palette, encoded, boardId);
      if (recordSnapshot) persistSnapshot(boardId, state, now, author, message, encoded);
      const event = eventOf ? eventOf(result, state, now) : null;
      if (event) persistEvent(boardId, event);
      return { value: result, event, state };
    });
  }

  function checkIdempotency(boardId, author, idem, fingerprint) {
    if (!idem) return null;
    const prev = queryOne("SELECT fingerprint, result FROM idempotency_keys WHERE board_id = ? AND author = ? AND idem_key = ?", boardId, author, idem);
    if (!prev) return null;
    if (prev.fingerprint !== fingerprint) throw new StorageError(409, "conflict", "idempotency key reused with different payload");
    return JSON.parse(prev.result);
  }

  function drainFeedback(boardId, instance) {
    const state = getBoardState(boardId);
    const cursorRow = queryOne("SELECT seq FROM feedback_cursors WHERE board_id = ? AND instance = ?", boardId, instance);
    const cursor = cursorRow ? cursorRow.seq : 0;
    const unseen = state.marks.filter(
      (m) => m.status === "open" && m.authorKind !== "agent" && markFeedbackSeq(m) > cursor && !m.replies?.some((r) => r.instance === instance),
    );
    if (unseen.length > 0) {
      const next = Math.max(...unseen.map(markFeedbackSeq));
      sql.exec(
        "INSERT INTO feedback_cursors (board_id, instance, seq) VALUES (?, ?, ?) ON CONFLICT(board_id, instance) DO UPDATE SET seq = excluded.seq",
        boardId,
        instance,
        next,
      );
    }
    return unseen.map(markSummary);
  }

  function getCard(boardId, cardId) {
    const card = getBoardState(boardId).cards.find((c) => c.id === cardId);
    return card ? { ...card, baseVersion: cardVersion(card.baseVersion) } : null;
  }

  const guide = makeWorkerGuide(getCard);
  function requireGuide(caller) {
    const problem = guide.problem(caller);
    if (problem) throw new StorageError(403, "forbidden", problem);
  }

  function recordCardRevisionAndIdem(boardId, cardId, record, baseVersion, now, author, message, idem, fingerprint) {
    const revSha = syncShortSha(`${boardId}:${cardId}:${record.rev}:${baseVersion}`);
    sql.exec(
      "INSERT INTO card_revisions (board_id, card_id, rev, sha, at, author, message, title, kind, content) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      boardId, cardId, record.rev, revSha, now, author, message, record.title, record.kind, record.content,
    );
    recordIdempotency(boardId, author, idem, fingerprint, record);
  }

  function recordIdempotency(boardId, author, idem, fingerprint, result) {
    if (!idem) return;
    sql.exec(
      "INSERT OR REPLACE INTO idempotency_keys (board_id, author, idem_key, fingerprint, result) VALUES (?, ?, ?, ?, ?)",
      boardId, author, idem, fingerprint, JSON.stringify(result),
    );
  }

  function resolvePutFrame(state, existing, requestedFrame) {
    if (requestedFrame) return defaultFrameFor(state, { ...(existing ? existing.frame : {}), ...requestedFrame });
    return existing ? existing.frame : defaultFrameFor(state, null);
  }

  function nextCardRev(boardId, cardId) {
    // A restored or recreated card is behind its own history, so its rev can't number the next revision.
    const { rev } = queryOne("SELECT COALESCE(MAX(rev), 0) + 1 AS rev FROM card_revisions WHERE board_id = ? AND card_id = ?", boardId, cardId);
    // Every saved card has a revision, so this only refuses new ones.
    if (rev === 1 && !isNewCardId(cardId)) throw new StorageError(400, "bad_request", "invalid card id");
    return rev;
  }

  function applyCardWriteMutation(state, nextSeq, now, params) {
    const { boardId, cardId, body, caller, idem, fingerprint, baseVersion, message } = params;
    const replayed = checkIdempotency(boardId, caller.instance, idem, fingerprint);
    if (replayed) return { __noop: true, value: replayed };
    const idx = state.cards.findIndex((c) => c.id === cardId);
    const existing = idx === -1 ? null : state.cards[idx];
    if (caller.kind === "agent" && !hasScope(caller.scopes, "write-or-edit", existing?.baseVersion ?? null))
      throw new StorageError(403, "forbidden", existing ? "missing edit scope" : "missing write scope");
    checkPrecondition(body.baseVersion, existing);
    const rev = nextCardRev(boardId, cardId);
    const record = buildCardRecord(cardId, body, existing, baseVersion, rev, resolvePutFrame(state, existing, body.frame), nextSeq, now, caller.instance);
    if (idx === -1) state.cards.push(record);
    else state.cards[idx] = record;
    replaceCardEdges(state, cardId, body.edges);
    recordCardRevisionAndIdem(boardId, cardId, record, baseVersion, now, caller.instance, message, idem, fingerprint);
    return record;
  }

  function normalizeCardInput(cardId, rawBody) {
    if (!isSavedId(cardId)) throw new StorageError(400, "bad_request", "invalid card id");
    const body = rawBody ?? {};
    const kind = body.kind || "html";
    if (!CARD_KINDS.includes(kind)) throw new StorageError(400, "bad_request", `invalid card kind: ${kind}`);
    if (body.content !== undefined && typeof body.content !== "string") throw new StorageError(400, "bad_request", "Cloudflare requires the full card body as a string");
    const content = body.content ?? "";
    return { body, kind, content };
  }

  async function prepareCardWrite(cardId, rawBody, idempotencyKey, request) {
    const { body, kind, content } = normalizeCardInput(cardId, rawBody);
    const baseVersion = "sha256:" + await sha256Hex(content);
    const fingerprint = await sha256Hex(JSON.stringify(request ?? { cardId, kind, title: body.title || cardId, content, baseVersion: body.baseVersion ?? null }));
    const idem = idempotencyKey || body.idempotencyKey || "";
    const trimmedMsg = typeof body.message === "string" ? body.message.trim() : "";
    return { body, baseVersion, fingerprint, idem, message: trimmedMsg || `write ${cardId}` };
  }

  /** `request` is what a retry must match when the caller's request isn't the card itself. */
  async function putCard(boardId, cardId, rawBody, caller, idempotencyKey = "", request = undefined) {
    const { body, baseVersion, fingerprint, idem, message } = await prepareCardWrite(cardId, rawBody, idempotencyKey, request);
    requireGuide(caller);
    const committed = commitBoard(
      boardId,
      (state, nextSeq, now) => applyCardWriteMutation(state, nextSeq, now, { boardId, cardId, body, caller, idem, fingerprint, baseVersion, message }),
      {
        author: caller.instance,
        message,
        eventOf: (card, _s, now) =>
          makeEvent("card.written", card.seq, now, caller, boardId, {
            cardId: card.id,
            card: { id: card.id, kind: card.kind, title: card.title, frame: card.frame, baseVersion: card.baseVersion, rev: card.rev, seq: card.seq },
          }),
      },
    );
    const card = committed.value;
    const userFeedback = caller.kind === "agent" ? drainFeedback(boardId, caller.instance) : [];
    return {
      card,
      event: committed.event,
      view: { id: card.id, kind: card.kind, title: card.title, url: `/v1/cards/${encodeURIComponent(card.id)}`, baseVersion: card.baseVersion, rev: card.rev, seq: card.seq, frame: card.frame, userFeedback },
    };
  }

  function commitCanvasUpdate(boardId, caller, message, mutate) {
    requireGuide(caller);
    return commitBoard(boardId, mutate, {
      author: caller.instance,
      message,
      eventOf: (res, _s, now) => makeEvent("canvas.updated", res.seq, now, caller, boardId),
    });
  }

  function findMarkOrThrow(state, markId) {
    const mark = state.marks.find((m) => m.id === markId);
    if (!mark) throw new StorageError(404, "not_found", `mark ${markId} not found`);
    return mark;
  }

  const workspace = {
    designGuide: guide.read,
    getBoardState,
    getCard,
    putCard,
    sendTestCard: (boardId, caller) =>
      putCard(boardId, "welcome", { kind: "html", title: "Welcome to Draugh", content: WELCOME_HTML, message: "send test card" }, caller, "send-test-card"),

    workspaceView() {
      const registry = readRegistry();
      const palette = registry.palette ?? "night";
      return {
        projects: registry.projects.map(({ id, name }) => ({ id, name })),
        boards: registry.boards.map((b) => boardMetaSummary(b, palette)),
        palette,
      };
    },

    createProject(name) {
      const cleanName = String(name ?? "").trim();
      if (!cleanName) throw new StorageError(400, "bad_request", "project name is required");
      return storage.transactionSync(() => {
        const registry = readRegistry();
        const id = workerProjectId(cleanName, registry.projects);
        registry.projects.push({ id, name: cleanName, createdAt: new Date().toISOString() });
        writeRegistry(registry);
        return { id, name: cleanName };
      });
    },

    updateProject(projectId, patch) {
      const cleanName = String(patch?.name ?? "").trim();
      if (!cleanName) throw new StorageError(400, "bad_request", "project name is required");
      return storage.transactionSync(() => {
        const registry = readRegistry();
        const project = registry.projects.find((p) => p.id === projectId);
        if (!project) throw new StorageError(404, "not_found", `project ${projectId} not found`);
        project.name = cleanName;
        writeRegistry(registry);
        return { id: project.id, name: project.name };
      });
    },

    deleteProject(projectId) {
      if (projectId === DEFAULT_PROJECT_ID) throw new StorageError(400, "bad_request", "cannot delete default project");
      return storage.transactionSync(() => {
        const registry = readRegistry();
        const idx = registry.projects.findIndex((p) => p.id === projectId);
        if (idx === -1) throw new StorageError(404, "not_found", `project ${projectId} not found`);
        const removed = registry.boards.filter((b) => b.projectId === projectId);
        if (removed.some((b) => b.id === DEFAULT_BOARD_ID)) {
          throw new StorageError(400, "bad_request", `Project ${projectId} holds board main; move it to another project first.`);
        }
        registry.projects.splice(idx, 1);
        registry.boards = registry.boards.filter((b) => b.projectId !== projectId);
        for (const b of removed) dropBoardTables(b.id);
        writeRegistry(registry);
        return { deleted: true };
      });
    },

    createBoard({ projectId = DEFAULT_PROJECT_ID, name, id: requestedId }) {
      const cleanName = boardName(name);
      if (requestedId !== undefined && !isBoardId(requestedId)) throw new StorageError(400, "bad_request", "invalid board id");
      return storage.transactionSync(() => {
        const registry = readRegistry();
        if (!registry.projects.some((p) => p.id === projectId)) throw new StorageError(404, "not_found", `project ${projectId} not found`);
        const id = requestedId ?? workerBoardId(cleanName, registry.boards);
        if (registry.boards.some((b) => b.id === id)) throw new StorageError(409, "conflict", `Board ${id} already exists`);
        const board = { id, projectId, name: cleanName, settled: false, createdAt: new Date().toISOString() };
        registry.boards.push(board);
        writeRegistry(registry);
        ensureBoard(id, registry.palette ?? "night");
        return { id, projectId, name: cleanName, settled: false, cardCount: 0, openMarks: 0 };
      });
    },

    updateBoard(boardId, rawPatch) {
      const patch = rawPatch ?? {};
      return storage.transactionSync(() => {
        const registry = readRegistry();
        const board = registry.boards.find((b) => b.id === boardId);
        if (!board) throw new StorageError(404, "not_found", `board ${boardId} not found`);
        const projectId = patch.projectId ?? board.projectId;
        if (!registry.projects.some((p) => p.id === projectId)) throw new StorageError(404, "not_found", `project ${projectId} not found`);
        if (patch.name !== undefined) board.name = boardName(patch.name);
        if (typeof patch.settled === "boolean") board.settled = patch.settled;
        board.projectId = projectId;
        writeRegistry(registry);
        return boardMetaSummary(board, registry.palette || "night");
      });
    },

    deleteBoard(boardId) {
      if (boardId === DEFAULT_BOARD_ID) throw new StorageError(400, "bad_request", "cannot delete main board");
      return storage.transactionSync(() => {
        const registry = readRegistry();
        const idx = registry.boards.findIndex((b) => b.id === boardId);
        if (idx === -1) throw new StorageError(404, "not_found", `board ${boardId} not found`);
        registry.boards.splice(idx, 1);
        writeRegistry(registry);
        dropBoardTables(boardId);
        return { deleted: true };
      });
    },

    boardView(boardId, { sandboxOrigin, signRenderToken = null, readonly = false } = {}) {
      const state = getBoardState(boardId);
      const openCounts = countOpenMarksByCard(state.marks);
      const openMarks = state.marks.filter((m) => m.status === "open").map(markSummary);
      const cards = state.cards.map((c) => ({
        id: c.id,
        kind: c.kind,
        title: c.title,
        url: renderCardUrl(sandboxOrigin, boardId, c.id, signRenderToken),
        apiUrl: `/v1/cards/${encodeURIComponent(c.id)}`,
        frame: c.frame,
        baseVersion: cardVersion(c.baseVersion),
        rev: c.rev,
        seq: c.seq,
        openMarks: openCounts.get(c.id) ?? 0,
        ...(c.meta ? { meta: c.meta } : {}),
        ...(c.kits ? { kits: c.kits } : {}),
      }));
      return {
        head: state.head,
        seq: state.seq,
        palette: state.palette,
        cards,
        edges: state.edges,
        openMarks,
        marks: openMarks,
        primitives: state.agentPrimitives,
        ink: state.canvasShapes,
        frames: state.canvasFrames,
        readonly,
      };
    },

    patchCardFrame(boardId, cardId, patch, caller) {
      return commitBoard(
        boardId,
        (state, nextSeq, now) => {
          const card = state.cards.find((c) => c.id === cardId);
          if (!card) throw new StorageError(404, "not_found", `card ${cardId} not found`);
          checkLayout(patch?.layoutGuard, caller, state);
          const frame = applyFramePatch(card.frame, patch);
          if (applyAutoFit(frame, patch?.autoFitHeight) === "noop") return { __noop: true, value: card };
          card.frame = frame;
          card.seq = nextSeq;
          card.updatedAt = now;
          return card;
        },
        {
          author: caller.instance,
          message: `place ${cardId}`,
          recordSnapshot: false,
          eventOf: (card, _s, now) => makeEvent("card.placed", card.seq, now, caller, boardId, { cardId: card.id, frame: card.frame }),
        },
      );
    },

    deleteCard(boardId, cardId, caller) {
      requireHuman(caller);
      return commitBoard(
        boardId,
        (state, nextSeq) => {
          const idx = state.cards.findIndex((c) => c.id === cardId);
          if (idx === -1) throw new StorageError(404, "not_found", `card ${cardId} not found`);
          state.cards.splice(idx, 1);
          state.edges = state.edges.filter((e) => e.from !== cardId && e.to !== cardId);
          detachCardMarks(state.marks, cardId, nextSeq);
          return { deleted: true, seq: nextSeq };
        },
        {
          author: caller.instance,
          message: `delete ${cardId}`,
          eventOf: (res, _s, now) => makeEvent("card.deleted", res.seq, now, caller, boardId, { cardId }),
        },
      );
    },

    cardHistory(boardId, cardId, limit = 50) {
      const cap = Math.max(1, Math.min(200, Number(limit) || 50));
      const rows = [...sql.exec("SELECT rev, sha, at, author, message FROM card_revisions WHERE board_id = ? AND card_id = ? ORDER BY rev DESC LIMIT ?", boardId, cardId, cap)];
      return rows.map((r) => ({ rev: r.rev, label: `v${r.rev}`, sha: r.sha, at: r.at, author: r.author, message: r.message }));
    },

    cardContentAt(boardId, cardId, sha) {
      const row = queryOne("SELECT content FROM card_revisions WHERE board_id = ? AND card_id = ? AND sha = ?", boardId, cardId, sha);
      return row ? row.content : null;
    },

    async revertCard(boardId, { cardId, targetSha, idempotencyKey }, caller) {
      const row = queryOne("SELECT kind, content FROM card_revisions WHERE board_id = ? AND card_id = ? AND sha = ?", boardId, cardId, targetSha);
      const current = getCard(boardId, cardId);
      if (!row || !current) throw new StorageError(404, "not_found", `revision ${targetSha} not found for ${cardId}`);
      return putCard(boardId, cardId, { title: current.title, kind: storedKind(row.kind), content: row.content, message: `revert ${cardId} to ${targetSha.slice(0, 7)}`, idempotencyKey }, caller, idempotencyKey);
    },

    async forkCard(boardId, sourceId, rawBody, caller, idempotencyKey = "") {
      const source = getCard(boardId, sourceId);
      if (!source) throw new StorageError(404, "not_found", `card ${sourceId} not found`);
      const body = rawBody ?? {};
      const key = idempotencyKey || body.idempotencyKey || crypto.randomUUID();
      const suffix = (await sha256Hex(`${sourceId}:${caller.instance}:${key}`)).slice(0, 6);
      const forkId = body.id ?? workerForkId(sourceId, suffix);
      const defaults = {
        kind: source.kind,
        title: `${source.title} variant`,
        content: source.content,
        frame: { ...source.frame, x: source.frame.x + source.frame.w + 64 },
        kits: source.kits,
        meta: source.meta,
        message: `fork ${sourceId} -> ${forkId}`,
      };
      const request = { sourceId, cardId: forkId, kind: body.kind, title: body.title, content: body.content };
      return putCard(boardId, forkId, { ...defaults, ...body, edges: [{ from: sourceId, to: forkId }] }, caller, key, request);
    },

    boardHistory(boardId, limit = 40) {
      const cap = Math.max(1, Math.min(200, Number(limit) || 40));
      return [...sql.exec("SELECT seq, sha, at, author, message FROM board_snapshots WHERE board_id = ? ORDER BY seq DESC LIMIT ?", boardId, cap)].map((r) => ({
        seq: r.seq,
        sha: r.sha,
        at: r.at,
        author: r.author,
        message: r.message,
      }));
    },

    restoreBoard(boardId, targetSha, caller) {
      requireHuman(caller);
      const row = queryOne("SELECT state FROM board_snapshots WHERE board_id = ? AND sha = ?", boardId, targetSha);
      if (!row) throw new StorageError(404, "not_found", `snapshot ${targetSha} not found`);
      const snap = readStoredBoard(row.state);
      return commitBoard(
        boardId,
        (state, nextSeq) => {
          state.markCounter = lastMarkNumber(state);
          state.cards = snap.cards ?? [];
          state.edges = snap.edges ?? [];
          state.marks = snap.marks ?? [];
          state.agentPrimitives = snap.agentPrimitives ?? [];
          state.canvasShapes = snap.canvasShapes ?? [];
          state.canvasFrames = snap.canvasFrames ?? [];
          state.palette = snap.palette ?? state.palette;
          return { seq: nextSeq };
        },
        {
          author: caller.instance,
          message: `restore ${targetSha.slice(0, 7)}`,
          eventOf: (_r, state, now) => makeEvent("board.restored", state.seq, now, caller, boardId, { sha: state.head }),
        },
      );
    },

    setPalette(boardId, palette, caller) {
      requireHuman(caller);
      if (!PALETTES.includes(palette)) throw new StorageError(400, "bad_request", `invalid palette: ${palette}`);
      return commitBoard(
        boardId,
        (state, nextSeq) => {
          state.palette = palette;
          const registry = readRegistry();
          registry.palette = palette;
          writeRegistry(registry);
          return { palette, seq: nextSeq };
        },
        {
          author: caller.instance,
          message: `palette ${palette}`,
          recordSnapshot: false,
          eventOf: (res, _s, now) => makeEvent("palette.changed", res.seq, now, caller, boardId, { palette }),
        },
      );
    },

    setHumanCanvas(boardId, body, caller) {
      requireHuman(caller);
      return commitCanvasUpdate(boardId, caller, "update canvas", (state, nextSeq) => {
        checkLayout(body?.layoutGuard, caller, state);
        const { shapes, frames, changes } = checkedCanvas(workerCanvasSave(state, body));
        const next = changes
          ? {
              canvasShapes: changeItems(state.canvasShapes, shapes, changes.deleteShapeIds, changes.order),
              canvasFrames: changeItems(state.canvasFrames, frames, changes.deleteFrameIds, changes.order),
            }
          : { canvasShapes: shapes, canvasFrames: frames };
        Object.assign(state, withoutOrphans(next));
        refuseCanvas(canvasProblem(state));
        return { seq: nextSeq, ink: state.canvasShapes, frames: state.canvasFrames };
      });
    },

    mutateCanvas: (boardId, body, caller) =>
      commitCanvasUpdate(boardId, caller, "mutate canvas", (state, nextSeq) => {
        const { canvasShapes, canvasFrames } = state;
        const edit = checkedCanvas(workerCanvasEdit(body, caller));
        editCanvas(state, edit, caller);
        if (!edit.changesOnly) return { seq: nextSeq, ink: state.canvasShapes, frames: state.canvasFrames };
        const shapes = differences(canvasShapes, state.canvasShapes);
        const frames = differences(canvasFrames, state.canvasFrames);
        return { seq: nextSeq, ink: shapes.changed, frames: frames.changed, deletedShapeIds: shapes.deleted, deletedFrameIds: frames.deleted };
      }),

    setAgentPrimitives: (boardId, body, caller) =>
      commitCanvasUpdate(boardId, caller, "draw primitives", (state, nextSeq) => {
        state.agentPrimitives = updateAgentPrimitivesList(state.agentPrimitives, checkedCanvas(workerDrawing(body)), caller);
        return { seq: nextSeq, primitives: state.agentPrimitives };
      }),

    setEdge(boardId, edge, connect, caller) {
      if (!edge || typeof edge.from !== "string" || typeof edge.to !== "string") {
        throw new StorageError(400, "bad_request", "edge requires from and to");
      }
      checkEdges([], [edge]);
      return commitBoard(
        boardId,
        (state, nextSeq) => {
          const missing = [edge.from, edge.to].find((id) => !state.cards.some((c) => c.id === id));
          if (missing !== undefined) throw new StorageError(404, "not_found", `card ${missing} not found`);
          const idx = state.edges.findIndex((e) => e.from === edge.from && e.to === edge.to);
          if (connect) {
            checkEdges(state.edges, [edge]);
            if (idx === -1) state.edges.push(edge);
            else state.edges[idx] = { ...state.edges[idx], ...edge };
          } else {
            if (idx === -1) return { __noop: true, value: { edges: state.edges, seq: state.seq } };
            state.edges.splice(idx, 1);
          }
          return { edges: state.edges, seq: nextSeq };
        },
        {
          author: caller.instance,
          message: `${connect ? "connect" : "disconnect"} ${edge.from} -> ${edge.to}`,
          eventOf: (res, _s, now) => makeEvent("edges.updated", res.seq, now, caller, boardId),
        },
      );
    },

    listMarks(boardId, query = {}, asItems = false) {
      const state = getBoardState(boardId);
      const page = workerMarkPage(state, query);
      if (typeof page === "string") throw new StorageError(400, "bad_request", page);
      const marks = page.marks.map(markSummary);
      if (asItems) return { items: marks, ...page.continuation };
      const legacy = { marks, seq: state.seq, truncated: page.truncated };
      return query.cursor === undefined ? legacy : { ...legacy, ...page.continuation };
    },

    createMark(boardId, rawBody, caller) {
      const body = rawBody ?? {};
      requireMarkLength(body.text);
      const authorKind = caller.kind === "agent" ? "agent" : "human";
      const pickArr = (v) => (authorKind === "agent" || !Array.isArray(v) ? [] : v);
      return commitBoard(
        boardId,
        (state, nextSeq, now) => {
          const prior = findRetriedMark(state, body, caller);
          if (prior) return { __noop: true, value: markSummary(prior) };
          const target = checkedMarkTarget(state, body.target || { cardId: body.cardId || null, x: 0, y: 0, w: 0, h: 0 });
          state.markCounter = lastMarkNumber(state) + 1;
          const mark = {
            id: `m${state.markCounter}`,
            seq: nextSeq,
            author: caller.instance,
            authorKind,
            status: "open",
            text: typeof body.text === "string" ? body.text : "",
            target,
            ...markState(state, target, body.view),
            anchor: body.anchor || { x: 0, y: 0 },
            strokes: pickArr(body.strokes),
            shapes: pickArr(body.shapes),
            replies: [],
            createdAt: now,
            resolvedAt: null,
          };
          for (const key of ["idempotencyKey", "tone", "noteSize", "lineRange"]) if (body[key]) mark[key] = body[key];
          state.marks.push(mark);
          return markSummary(mark);
        },
        {
          author: caller.instance,
          message: "create mark",
          eventOf: (mark, _s, now) => makeEvent("mark.created", mark.seq, now, caller, boardId, { cardId: mark.target?.cardId ?? null, markId: mark.id, mark }),
        },
      );
    },

    updateMark(boardId, markId, body, caller) {
      return commitBoard(
        boardId,
        (state, nextSeq) => {
          const mark = findMarkOrThrow(state, markId);
          requireEditor(mark, caller);
          applyMarkPatch(state, mark, body ?? {});
          delete mark.feedbackSeq;
          mark.seq = nextSeq;
          return markSummary(mark);
        },
        {
          author: caller.instance,
          message: `update ${markId}`,
          recordSnapshot: false,
          eventOf: (mark, _s, now) => makeEvent("mark.updated", mark.seq, now, caller, boardId, { cardId: mark.target?.cardId ?? null, markId: mark.id, mark }),
        },
      );
    },

    replyMark(boardId, markId, body, caller) {
      return commitBoard(
        boardId,
        (state, nextSeq, now) => {
          const mark = findMarkOrThrow(state, markId);
          const status = ["seen", "working", "addressed"].includes(body?.status) ? body.status : "seen";
          const replyBody = typeof body?.body === "string" ? body.body : typeof body?.reply === "string" ? body.reply : "";
          requireMarkLength(replyBody);
          mark.replies = [...(Array.isArray(mark.replies) ? mark.replies : []), { instance: caller.instance, status, body: replyBody, at: now }];
          mark.feedbackSeq = markFeedbackSeq(mark);
          mark.seq = nextSeq;
          return markSummary(mark);
        },
        {
          author: caller.instance,
          message: `reply ${markId}`,
          eventOf: (mark, _s, now) => makeEvent("mark.acked", mark.seq, now, caller, boardId, { cardId: mark.target?.cardId ?? null, markId: mark.id, mark }),
        },
      );
    },

    resolveMark(boardId, markId, caller) {
      return commitBoard(
        boardId,
        (state, nextSeq, now) => {
          const mark = findMarkOrThrow(state, markId);
          requireEditor(mark, caller);
          mark.status = "resolved";
          mark.resolvedAt = now;
          mark.seq = nextSeq;
          return markSummary(mark);
        },
        {
          author: caller.instance,
          message: `resolve ${markId}`,
          eventOf: (mark, _s, now) => makeEvent("mark.resolved", mark.seq, now, caller, boardId, { cardId: mark.target?.cardId ?? null, markId: mark.id, mark }),
        },
      );
    },

    async submitFeedback(boardId, body, caller, idempotencyKey) {
      requireHuman(caller);
      requireMarkLength(body?.message);
      const idem = feedbackKey(idempotencyKey, body);
      const fingerprint = idem && await sha256Hex(JSON.stringify([body?.markIds, body?.message]));
      return commitBoard(
        boardId,
        (state, nextSeq, now) => {
          const replayed = checkIdempotency(boardId, caller.instance, idem, fingerprint);
          if (replayed) return { __noop: true, value: replayed };
          const requested = Array.isArray(body?.markIds) ? new Set(body.markIds) : null;
          const matched = state.marks.filter((m) => m.status === "open" && m.authorKind !== "agent" && (requested ? requested.has(m.id) : !m.submittedAt));
          for (const m of matched) m.submittedAt = now;
          const markIds = matched.map((m) => m.id);
          const receipt = { seq: nextSeq, submittedAt: now, markIds, count: markIds.length };
          recordIdempotency(boardId, caller.instance, idem, fingerprint, receipt);
          return receipt;
        },
        {
          author: caller.instance,
          message: "submit feedback",
          recordSnapshot: false,
          eventOf: ({ seq, markIds }, state, now) => {
            const sent = state.marks.filter((mark) => markIds.includes(mark.id)).map(markSummary);
            const message = typeof body?.message === "string" ? body.message.trim() : "";
            return makeEvent("review.submitted", seq, now, caller, boardId, { markId: markIds[0] ?? null, markIds, ...workerReviewMarks(sent), ...(message ? { message } : {}) });
          },
        },
      );
    },

    replayEvents(boardId, since = 0, excludeInstance = null) {
      const rows = [...sql.exec("SELECT seq, event FROM board_events WHERE board_id = ? AND seq > ? ORDER BY seq ASC", boardId, Number(since) || 0)];
      const events = rows.map((r) => readStoredEvent(r.event)).filter((ev) => ev.instance !== excludeInstance);
      return { seq: getBoardState(boardId).seq, events };
    },

    /** What `pollBoardEvents` reads of a board on the main server. */
    eventSource: {
      board: async (boardId) => {
        const board = readRegistry().boards.find(({ id }) => id === boardId);
        if (!board) throw boardNotFound(boardId);
        return {
          boardGeneration: board.createdAt,
          replayEvents: async (since, caller) => {
            const { seq: head, events } = workspace.replayEvents(boardId, since, caller.kind === "human" ? null : caller.instance);
            return { events, head, ...queryOne("SELECT MIN(seq) - 1 AS floor FROM board_events WHERE board_id = ?", boardId) };
          },
          listMarks: async (query) => workspace.listMarks(boardId, query, true),
          snapshot: async () => getBoardState(boardId),
        };
      },
      listenForReviews: async (boardId, listener) => {
        const was = queryOne("SELECT receiver, seq, seen_at AS seenAt FROM review_receivers WHERE board_id = ?", boardId);
        const { held, turn } = listenForReviews(was, listener, getBoardState(boardId).seq, Date.now());
        if (held !== was) sql.exec("INSERT OR REPLACE INTO review_receivers (board_id, receiver, seq, seen_at) VALUES (?, ?, ?, ?)", boardId, held.receiver, held.seq, held.seenAt);
        return turn;
      },
      handOverReviews: async (boardId, receiver, seq) =>
        queryOne("UPDATE review_receivers SET seq = MAX(seq, ?), seen_at = ? WHERE board_id = ? AND receiver = ? RETURNING board_id", seq, Date.now(), boardId, receiver) !== null,
    },

    recentFeed(limit = 50) {
      const cap = Math.max(1, Math.min(200, Number(limit) || 50));
      const boardNames = new Map(readRegistry().boards.map((b) => [b.id, b.name]));
      const rows = [...sql.exec("SELECT board_id, event FROM board_events ORDER BY rowid DESC LIMIT ?", cap)];
      return { items: rows.map((r) => ({ ...readStoredEvent(r.event), boardId: r.board_id, boardName: boardNames.get(r.board_id) ?? r.board_id })) };
    },

    readTrace(boardId, limit = 500) {
      getBoardState(boardId);
      const row = queryOne("SELECT steps FROM board_traces WHERE board_id = ?", boardId);
      const steps = row ? JSON.parse(row.steps) : [];
      return { steps: steps.slice(-Math.max(1, Math.min(2000, Number(limit) || 500))) };
    },

    syncTrace(boardId, body, caller) {
      getBoardState(boardId);
      const incoming = Array.isArray(body?.steps) ? body.steps : [];
      const source = typeof body?.source === "string" ? body.source : null;
      const row = queryOne("SELECT steps FROM board_traces WHERE board_id = ?", boardId);
      const existing = row ? JSON.parse(row.steps) : [];
      const scope = source ? "edit" : "write";
      if (!caller.scopes.has(scope)) throw new StorageError(403, "forbidden", "missing required scope: " + scope);
      const merged = (source
        ? [...existing.filter((s) => s.source !== source), ...incoming.map((step) => ({ ...step, source }))]
        : [...existing, ...incoming]).slice(-2000);
      sql.exec("INSERT INTO board_traces (board_id, steps) VALUES (?, ?) ON CONFLICT(board_id) DO UPDATE SET steps = excluded.steps", boardId, JSON.stringify(merged));
      return { steps: merged, count: merged.length };
    },

    async verifyGrantToken(token, oauthMcp = false) {
      if (!token || (!oauthMcp && isMcpToken(token))) return null;
      const row = queryOne("SELECT instance, scopes, api_only, approved_at FROM auth_grants WHERE token_hash = ?", await sha256Hex(token));
      return row ? { kind: "agent", grantedAt: row.approved_at, ...(row.api_only ? { apiOnly: true } : {}), instance: row.instance, scopes: new Set(JSON.parse(row.scopes)) } : null;
    },

    listGrants() {
      return [...sql.exec("SELECT instance, scopes, approved_by, approved_at, api_only FROM auth_grants ORDER BY approved_at DESC")].map((r) => ({
        instance: r.instance,
        scopes: JSON.parse(r.scopes),
        approvedBy: r.approved_by,
        ...(r.api_only ? { apiOnly: true } : {}),
        approvedAt: r.approved_at,
      }));
    },

    enrollAgent(request, origin = "") {
      if (!isEnrollment(request) || request.host.length > 255) {
        throw new StorageError(400, "bad_request", "invalid enrollment identity, host or scopes");
      }
      const instance = `${request.name}@${request.label}`;
      const now = Date.now();
      sql.exec("DELETE FROM auth_enrollments WHERE expires_at <= ?", new Date(now).toISOString());
      const pending = [...sql.exec("SELECT instance FROM auth_enrollments WHERE status = 'pending'")];
      if (pending.some((row) => row.instance === instance)) throw new StorageError(409, "conflict", "already pending");
      if (pending.length >= MAX_PENDING_ENROLLMENTS) throw new StorageError(503, "unavailable", "too many pending enrollments");
      const ticket = createTicket(origin, now);
      storage.transactionSync(() => {
        sql.exec(
          "INSERT INTO auth_enrollments (enrollment_id, user_code, instance, scopes, host, status, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
          ticket.enrollmentId, ticket.userCode, instance, JSON.stringify(request.requestedScopes), request.host, "pending", ticket.expiresAt,
        );
      });
      return ticket;
    },

    pending() {
      return [...sql.exec("SELECT user_code, instance, host, scopes, expires_at FROM auth_enrollments WHERE status = 'pending' AND expires_at > ?", new Date(Date.now()).toISOString())]
        .map((row) => ({ userCode: row.user_code, instance: row.instance, host: row.host, requestedScopes: JSON.parse(row.scopes), expiresAt: row.expires_at }));
    },

    deny(userCode) {
      return Boolean(queryOne(
        "UPDATE auth_enrollments SET status = 'denied' WHERE user_code = ? AND status = 'pending' AND expires_at > ? RETURNING user_code",
        String(userCode).trim().toUpperCase(), new Date(Date.now()).toISOString(),
      ));
    },

    async pollEnrollment(enrollmentId) {
      const read = () => {
        const row = queryOne("SELECT instance, scopes, status, approved_by, expires_at FROM auth_enrollments WHERE enrollment_id = ?", enrollmentId);
        if (!row) throw new StorageError(404, "not_found", "enrollment not found");
        return Date.parse(row.expires_at) <= Date.now() ? { status: "expired" } : row;
      };
      const { status } = read();
      if (status !== "approved") return { status };
      const token = agentToken(enrollmentId);
      // Read again after hashing: another poll or a revoke can run while this waits.
      const tokenHash = await sha256Hex(token);
      return storage.transactionSync(() => {
        const { status, instance, scopes: stored, approved_by: approvedBy } = read();
        if (status !== "approved") return { status };
        const scopes = JSON.parse(stored);
        saveGrant({ instance, scopes, approvedBy }, tokenHash, currentApproval(instance));
        sql.exec("UPDATE auth_enrollments SET status = 'claimed' WHERE enrollment_id = ?", enrollmentId);
        return { status, token, instance, scopes };
      });
    },

    async issueGrant(body, approver) {
      if (body?.remoteMcp) throw new StorageError(400, "bad_request", "Invalid agent token request");
      const token = agentToken();
      const tokenHash = await sha256Hex(token);
      return storage.transactionSync(() => {
        const { details, current } = reviewGrant(body, approver);
        return { ...saveGrant(details, tokenHash, current), token };
      });
    },

    /** Permits one collection. Any current grant keeps working until then. */
    approveEnrollment(userCode, scopes, approver) {
      return storage.transactionSync(() => {
        const row = queryOne(
          "SELECT enrollment_id, instance, scopes FROM auth_enrollments WHERE user_code = ? AND status = 'pending' AND expires_at > ?",
          String(userCode).trim().toUpperCase(), new Date(Date.now()).toISOString(),
        );
        if (!row) throw new StorageError(404, "not_found", "pending user code not found or expired");
        const details = reviewedGrant(row.instance, JSON.parse(row.scopes), scopes, approver);
        if (!details) throw new StorageError(400, "bad_request", "Reserved identity or invalid requested scopes");
        retireRequests(row.instance);
        sql.exec(
          "UPDATE auth_enrollments SET status = 'approved', scopes = ?, approved_by = ? WHERE enrollment_id = ?",
          JSON.stringify(details.scopes), approver, row.enrollment_id,
        );
        return details;
      });
    },

    /** Records an approved OAuth delivery in one step, outside the public device-code queue. */
    approveOAuth(deliveryId, body, approver) {
      const { userCode, expiresAt } = createTicket("", Date.now());
      storage.transactionSync(() => {
        const { details } = reviewGrant(body, approver);
        retireRequests(details.instance);
        sql.exec(
          "INSERT INTO auth_enrollments (enrollment_id, user_code, instance, scopes, host, status, approved_by, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
          deliveryId, userCode, details.instance, JSON.stringify(details.scopes), "", "approved", approver, expiresAt,
        );
      });
    },

    revokeGrant(instance) {
      const cancelled = retireRequests(instance);
      return Boolean(queryOne("DELETE FROM auth_grants WHERE instance = ? RETURNING instance", instance)) || cancelled;
    },

    cardContents: () => [...sql.exec("SELECT state FROM boards")].flatMap(({ state }) => readStoredBoard(state).cards.map((card) => card.content)),
    listAssetIndex: () => [...sql.exec("SELECT name, mime, size, created_at, accessed_at FROM asset_index ORDER BY accessed_at ASC")],
    getAssetIndex: (name) => queryOne("SELECT name, mime, size, created_at, accessed_at FROM asset_index WHERE name = ?", name),
    touchAssetIndex: (name, nowMs = Date.now()) => sql.exec("UPDATE asset_index SET accessed_at = ? WHERE name = ?", nowMs, name),
    upsertAssetIndex: ({ name, mime, size, nowMs = Date.now() }) =>
      sql.exec(
        "INSERT INTO asset_index (name, mime, size, created_at, accessed_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(name) DO UPDATE SET mime = excluded.mime, size = excluded.size, accessed_at = excluded.accessed_at",
        name,
        mime,
        size,
        nowMs,
        nowMs,
      ),
    removeAssetIndex: (name) => sql.exec("DELETE FROM asset_index WHERE name = ?", name),
  };
  return workspace;
}
