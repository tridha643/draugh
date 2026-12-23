import type { Point } from "../../../src/domain/geo";
import type { Card, Edge } from "../types";
import type { NavDirection } from "./boardNavigation";
import { panBy, placeAt, screenToWorld, type Camera, type Viewport } from "./camera";
import type { GlideVelocity } from "./cameraMotion";
import { boundsCenter } from "./planeGeometry";
import { trackVelocity, type PointerSample } from "./spring";

const COMMIT_RATIO = 0.35;
const COMMIT_PX = 56;
const FLICK_AHEAD_S = 0.15;
const STILL_MS = 50;
const AXIS_FLIP_PX = 24;
const CATCH_UP_PX = 80;
const RUBBER_PX = 70;

const middle = (view: Viewport): Point => ({ x: view.w / 2, y: view.h / 2 });

export function nearestCard(cards: readonly Card[], camera: Camera, view: Viewport): Card | null {
  const at = screenToWorld(camera, middle(view));
  const far = (card: Card): number => {
    const center = boundsCenter(card.frame);
    return Math.hypot(center.x - at.x, center.y - at.y);
  };
  return cards.reduce<Card | null>((best, card) => (best && far(best) <= far(card) ? best : card), null);
}

export function cardInView(cards: readonly Card[], camera: Camera, view: Viewport, fit: (card: Card) => Camera): Card | null {
  const card = nearestCard(cards, camera, view);
  if (!card) return null;
  const fitted = fit(card);
  const center = boundsCenter(card.frame);
  const off = (axis: "x" | "y"): number => Math.abs(center[axis] * (camera.z - fitted.z) + camera[axis] - fitted[axis]);
  const isFitted = Math.abs(Math.log(camera.z / fitted.z)) < 0.15 && off("x") < view.w * 0.15 && off("y") < view.h * 0.15;
  return isFitted ? card : null;
}

const UNIT: Readonly<Record<NavDirection, Point>> = { right: { x: 1, y: 0 }, left: { x: -1, y: 0 }, down: { x: 0, y: 1 }, up: { x: 0, y: -1 } };

export function neighborCard(cards: readonly Card[], edges: readonly Edge[], from: Point, fromId: string | undefined, direction: NavDirection): Card | null {
  const unit = UNIT[direction];
  let best: Card | null = null;
  let bestScore = Infinity;
  for (const card of cards) {
    const center = boundsCenter(card.frame);
    const dx = center.x - from.x;
    const dy = center.y - from.y;
    const along = dx * unit.x + dy * unit.y;
    const across = Math.abs(dx * unit.y) + Math.abs(dy * unit.x);
    if (card.id === fromId || along <= 16 || across > along * 2) continue;
    const isLinked = edges.some(({ from: a, to: b }) => (a === fromId && b === card.id) || (b === fromId && a === card.id));
    const score = (along + across * 2.2) * (isLinked ? 0.65 : 1);
    if (score < bestScore) [best, bestScore] = [card, score];
  }
  return best;
}

export function blendCameras(from: Camera, to: Camera, amount: number, view: Viewport): Camera {
  const mid = middle(view);
  const a = screenToWorld(from, mid);
  const b = screenToWorld(to, mid);
  return placeAt(mid, { x: a.x + (b.x - a.x) * amount, y: a.y + (b.y - a.y) * amount }, from.z * (to.z / from.z) ** amount);
}

const rubber = (distance: number): number => Math.sign(distance) * RUBBER_PX * (1 - 1 / (1 + Math.abs(distance) / (2 * RUBBER_PX)));

interface SwipeOptions {
  readonly cards: readonly Card[];
  readonly edges: readonly Edge[];
  readonly from: Card | null;
  readonly home: Camera;
  readonly live: Camera;
  readonly view: Viewport;
  readonly start: Point;
  readonly fit: (card: Card) => Camera;
}

export interface SwipeFrame {
  readonly camera: Camera;
  readonly direction: NavDirection;
  readonly target: Card | null;
  readonly willLand: boolean;
}

export interface SwipeEnd {
  readonly target: Card | null;
  readonly velocity: GlideVelocity;
}

export function trackCardSwipe({ cards, edges, from, home, live, view, start, fit }: SwipeOptions) {
  const origin = from ? boundsCenter(from.frame) : screenToWorld(home, middle(view));
  let axis: "x" | "y" | null = null;
  let samples: readonly PointerSample[] = [];
  let velocity = 0;
  let last: (SwipeFrame & { readonly distance: number; readonly need: number }) | null = null;

  const directionOf = (distance: number): NavDirection => {
    if (axis === "x") return distance < 0 ? "right" : "left";
    return distance < 0 ? "down" : "up";
  };
  const chooseAxis = ({ x, y }: Point): "x" | "y" => {
    if (axis === "x") return Math.abs(x) < 10 && Math.abs(y) > AXIS_FLIP_PX ? "y" : "x";
    if (axis === "y") return Math.abs(y) < 10 && Math.abs(x) > AXIS_FLIP_PX ? "x" : "y";
    return Math.abs(x) >= Math.abs(y) ? "x" : "y";
  };

  const move = (at: Point, time: number): SwipeFrame => {
    const moved = { x: at.x - start.x, y: at.y - start.y };
    const chosen = chooseAxis(moved);
    if (chosen !== axis) samples = [];
    axis = chosen;
    const distance = moved[axis];
    ({ samples, velocity } = trackVelocity(samples, { t: time, x: distance }));
    const direction = directionOf(distance);
    const target = neighborCard(cards, edges, origin, from?.id, direction);
    // why: a finger can catch the Board mid-flight, so it glides on under the finger instead of jumping.
    const rest = blendCameras(live, home, Math.min(1, Math.abs(distance) / CATCH_UP_PX), view);
    if (!target) {
      const pull = rubber(distance);
      last = { camera: panBy(rest, axis === "x" ? pull : 0, axis === "y" ? pull : 0), direction, target, willLand: false, distance, need: Infinity };
      return last;
    }
    const goal = fit(target);
    const span = Math.max(COMMIT_PX, Math.abs(boundsCenter(target.frame)[axis] - origin[axis]) * goal.z);
    // why: a toolbar thumb has little room below it, so sliding down lands sooner.
    const room = direction === "up" ? Math.max(20, (view.h - start.y) * 0.6) : Infinity;
    const need = Math.min(span * COMMIT_RATIO, COMMIT_PX, room);
    last = { camera: blendCameras(rest, goal, Math.min(1, Math.abs(distance) / span), view), direction, target, willLand: Math.abs(distance) >= need, distance, need };
    return last;
  };

  const end = (time: number): SwipeEnd => {
    if (!last || !axis) return { target: null, velocity: { vx: 0, vy: 0, vz: 0 } };
    const { distance, need, target, camera } = last;
    const speed = time - (samples.at(-1)?.t ?? 0) > STILL_MS ? 0 : velocity;
    const reach = (distance + speed * FLICK_AHEAD_S) * Math.sign(distance);
    const world = -speed / camera.z;
    return { target: reach >= need ? target : null, velocity: { vx: axis === "x" ? world : 0, vy: axis === "y" ? world : 0, vz: 0 } };
  };
  return { move, end };
}
