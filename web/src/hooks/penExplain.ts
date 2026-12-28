import type { Bounds } from "../../../src/domain/geo";
import { GLIDE_OMEGA_AUTO } from "../engine/cameraMotion";
import type { AnchorRect } from "../engine/elementCaps";
import { penStepsOf, type PenStep } from "../engine/server-sync/penSteps";
import { resolveCardAnchor, scrollCard } from "../primitives/liveCardFrames";
import { ARROW_W_PX, cardElement, penNoteHeight, writePenNote } from "../primitives/penNote";
import type { Frame } from "../types";
import { glideIntoView } from "./glideIntoView";
import type { CameraController } from "./useCameraController";

const LONGEST_LINE = 32;
const SHORTEST_LINE = 20;
const LETTER_PX = 10.3;
const READABLE_ZOOM = 0.6;
const SMALLEST_ZOOM = 0.5;
const EDGE_PX = 60;
const FIND_TRIES = 6;
const FIND_WAIT_MS = 250;

interface PenStage {
  readonly world: HTMLElement | null;
  readonly camera: CameraController;
  readonly cardFrame: (cardId: string) => Frame | undefined;
  readonly isCameraFree: () => boolean;
}

export function wrapPenText(text: string, longest: number): string[] {
  const lines: string[] = [];
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const last = lines.at(-1);
    if (last !== undefined && last.length + word.length < longest) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word.length > longest ? `${word.slice(0, longest - 1)}…` : word);
  }
  return lines;
}

export function partOnCard({ x, y, w, h }: AnchorRect, card: Pick<Frame, "w" | "h">): AnchorRect | null {
  const left = Math.max(0, x);
  const top = Math.max(0, y);
  const part = { x: left, y: top, w: Math.min(card.w, x + w) - left, h: Math.min(card.h, y + h) - top };
  return part.w > 0 && part.h > 0 ? part : null;
}

async function elementRect(cardId: string, selector: string): Promise<AnchorRect | null> {
  return (await resolveCardAnchor(cardId, { selector }))?.rect ?? null;
}

async function findElement(cardId: string, selector: string, frame: Frame): Promise<AnchorRect | null> {
  const rect = await elementRect(cardId, selector);
  if (!rect) return null;
  const isShown = rect.y >= 0 && rect.y + Math.min(rect.h, frame.h) <= frame.h;
  if (isShown) return partOnCard(rect, frame);
  scrollCard(cardId, rect.y - (frame.h - rect.h) / 2);
  const scrolled = await elementRect(cardId, selector);
  return scrolled && partOnCard(scrolled, frame);
}

async function waitForElement(cardId: string, selector: string, frame: Frame): Promise<AnchorRect | null> {
  for (let tries = 0; tries < FIND_TRIES; tries++) {
    const found = await findElement(cardId, selector, frame);
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, FIND_WAIT_MS));
  }
  return null;
}

function linesFor(text: string, cardWidth: number): string[] {
  return wrapPenText(text, Math.min(LONGEST_LINE, Math.max(SHORTEST_LINE, Math.floor((cardWidth - ARROW_W_PX) / LETTER_PX))));
}

function withNoteRoom({ x, y, w, h }: Frame, lineCount: number, z: number): Bounds {
  return { x, y: y - EDGE_PX / z, w, h: h + (penNoteHeight(lineCount) + 2 * EDGE_PX) / z };
}

function zoomToFit({ w, h }: Frame, { viewport }: CameraController): number {
  return Math.min(1, (viewport.w - EDGE_PX) / w, Math.max(EDGE_PX, viewport.h - 6 * EDGE_PX) / h);
}

// why: fitting all of a tall Card makes it too small to read, so the camera shows the part that ends at the circled element.
export function readablePart(frame: Frame, viewport: CameraController["viewport"], zoom: number, circled: AnchorRect | null): Frame {
  const z = Math.min(1, Math.max(READABLE_ZOOM, zoom));
  const isTooWide = (viewport.w - EDGE_PX) / frame.w < SMALLEST_ZOOM;
  const w = isTooWide ? (viewport.w - EDGE_PX) / z : frame.w;
  const bottom = circled ? circled.y + circled.h : frame.h;
  const top = Math.max(0, bottom - Math.max(EDGE_PX, viewport.h - 6 * EDGE_PX) / z);
  const middle = circled ? circled.x + circled.w / 2 : 0;
  const left = Math.min(frame.w - w, Math.max(0, middle - w / 2));
  return { ...frame, x: frame.x + left, y: frame.y + top, w, h: bottom - top };
}

// why: the note keeps its size on screen, so its line breaks and the room it needs depend on the zoom the camera ends at.
function frameCard(camera: CameraController, frame: Frame, text: string): string[] {
  const { liveZoom, glideToBounds } = camera;
  const now = liveZoom.get();
  const fitted = zoomToFit(frame, camera);
  const isReadable = now >= Math.min(READABLE_ZOOM, fitted);
  const lines = linesFor(text, frame.w * (isReadable ? now : fitted));
  if (isReadable) glideIntoView(camera, withNoteRoom(frame, lines.length, now));
  else glideToBounds(withNoteRoom(frame, lines.length, fitted), undefined, GLIDE_OMEGA_AUTO);
  return lines;
}

async function untilTabShown(): Promise<void> {
  if (!document.hidden) return;
  await new Promise((resolve) => document.addEventListener("visibilitychange", resolve, { once: true }));
}

let hasReaderMoved = false;
const onReaderMove = () => {
  hasReaderMoved = true;
};
for (const type of ["pointerdown", "wheel", "keydown"]) window.addEventListener(type, onReaderMove, { capture: true, passive: true });

const isTooBig = (frame: Frame, camera: CameraController): boolean => zoomToFit(frame, camera) < SMALLEST_ZOOM;

function showCard(frame: Frame, circled: AnchorRect | null, text: string, { camera, isCameraFree }: PenStage): string[] {
  const zoom = camera.liveZoom.get();
  const part = isTooBig(frame, camera) ? readablePart(frame, camera.viewport, zoom, circled) : frame;
  return !hasReaderMoved && isCameraFree() ? frameCard(camera, part, text) : linesFor(text, part.w * zoom);
}

async function showElement({ cardId, text, selector }: PenStep, frame: Frame, stage: PenStage): Promise<{ lines: string[]; at: AnchorRect | null }> {
  const isPartShown = isTooBig(frame, stage.camera);
  const known = isPartShown ? await findElement(cardId, selector, frame) : null;
  const lines = showCard(frame, known, text, stage);
  if (known) return { lines, at: known };
  // why: a Card off screen may have no live page to search until the camera reaches it.
  const at = await waitForElement(cardId, selector, frame);
  return { lines: at && isPartShown ? showCard(frame, at, text, stage) : lines, at };
}

async function playStep(step: PenStep, stage: PenStage): Promise<void> {
  const { cardId, text, selector } = step;
  const card = await cardElement(stage.world, cardId);
  const frame = stage.cardFrame(cardId);
  if (!frame || !card || !text.trim()) return;
  const { lines, at } = selector ? await showElement(step, frame, stage) : { lines: showCard(frame, null, text, stage), at: null };
  const follow = async () => {
    const rect = await elementRect(cardId, selector);
    return rect && partOnCard(rect, frame);
  };
  const circled = at && { at, follow, holdsNote: isTooBig(frame, stage.camera) };
  await writePenNote(card, stage.camera.liveZoom, { lines, spoken: text, circled });
}

let playing: Promise<void> = Promise.resolve();
let queued = 0;

export function explainWithPen(steps: unknown, stage: PenStage): Promise<void> {
  if (queued === 0) hasReaderMoved = false;
  queued++;
  playing = playing
    .then(async () => {
      for (const step of penStepsOf(steps)) {
        await untilTabShown();
        await playStep(step, stage);
      }
    })
    .catch(() => undefined)
    .finally(() => {
      queued--;
    });
  return playing;
}
