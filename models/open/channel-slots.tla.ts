/**
 * Models `followReviews` in `src/adapters/mcp/channel.ts` opening one stream per board against the shared
 * `MAX_HOLD_CONNECTIONS` gate in `src/adapters/http/server.ts`. A refused follower pauses and retries forever, so `open`
 * is fair. Streams stay up until their board goes away, so nothing here frees a slot.
 *
 * Left out: dropped links, board changes, and the other clients that share the same slots.
 */
type Board = "main" | "plan" | "design";

/** `MAX_HOLD_CONNECTIONS`, scaled down below the number of boards. */
const CAP = 2;

let streaming: Record<Board, boolean> = { main: false, plan: false, design: false };
let heard: Record<Board, boolean> = { main: false, plan: false, design: false };

const held = () => Number(streaming.main) + Number(streaming.plan) + Number(streaming.design);

/** @fair */
export const open = (board: Board) => {
  if (streaming[board] || held() >= CAP) return;
  streaming[board] = true;
};

/**
 * Each board already has a submitted review waiting.
 * @fair
 */
export const deliver = (board: Board) => {
  if (!streaming[board]) return;
  heard[board] = true;
};

export const staysWithinCap = () => held() <= CAP;

/** @eventually */
export const everyReviewIsHeard = () => heard.main && heard.plan && heard.design;
