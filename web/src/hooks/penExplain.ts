import type { Bounds } from "../../../src/domain/geo";
import { GLIDE_OMEGA_AUTO } from "../engine/cameraMotion";
import type { AnchorRect } from "../engine/elementCaps";
import { penStepsOf } from "../engine/server-sync/penSteps";
import { resolveCardAnchor, scrollCard } from "../primitives/liveCardFrames";
import { ARROW_W_PX, cardElement, penNoteHeight, writePenNote } from "../primitives/penNote";
import type { Frame } from "../types";
import { glideIntoView } from "./glideIntoView";
import type { CameraController } from "./useCameraController";

const LONGEST_LINE = 32;
const SHORTEST_LINE = 20;
const LETTER_PX = 10.3;
const READABLE_ZOOM = 0.6;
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

async function findElement(cardId: string, selector: string, cardHeight: number): Promise<AnchorRect | null> {
  for (let tries = 0; tries < FIND_TRIES; tries++) {
    const rect = (await resolveCardAnchor(cardId, { selector }))?.rect;
    if (rect) {
      const isShown = rect.y >= 0 && rect.y + Math.min(rect.h, cardHeight) <= cardHeight;
      if (isShown) return rect;
      scrollCard(cardId, rect.y - (cardHeight - rect.h) / 2);
      return (await resolveCardAnchor(cardId, { selector }))?.rect ?? null;
    }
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

// why: the note keeps its size on screen, so its line breaks and the room it needs depend on the zoom the camera ends at.
function frameCard({ viewport, liveZoom, glideToBounds, viewportWorld }: CameraController, frame: Frame, text: string): string[] {
  const now = liveZoom.get();
  const fitted = Math.min(1, (viewport.w - EDGE_PX) / frame.w, Math.max(EDGE_PX, viewport.h - 6 * EDGE_PX) / frame.h);
  const isReadable = now >= Math.min(READABLE_ZOOM, fitted);
  const lines = linesFor(text, frame.w * (isReadable ? now : fitted));
  if (isReadable) glideIntoView({ viewportWorld, glideToBounds }, withNoteRoom(frame, lines.length, now));
  else glideToBounds(withNoteRoom(frame, lines.length, fitted), undefined, GLIDE_OMEGA_AUTO);
  return lines;
}

async function untilTabShown(): Promise<void> {
  if (!document.hidden) return;
  await new Promise((resolve) => document.addEventListener("visibilitychange", resolve, { once: true }));
}

async function playSteps(steps: unknown, { world, camera, cardFrame, isCameraFree }: PenStage): Promise<void> {
  await untilTabShown();
  const listening = new AbortController();
  let hasReaderMoved = false;
  const onReaderMove = () => {
    hasReaderMoved = true;
  };
  for (const type of ["pointerdown", "wheel"]) window.addEventListener(type, onReaderMove, { capture: true, passive: true, signal: listening.signal });
  try {
    for (const { cardId, text, selector } of penStepsOf(steps)) {
      const card = await cardElement(world, cardId);
      const frame = cardFrame(cardId);
      if (!frame || !card || !text.trim()) continue;
      const mayMove = !hasReaderMoved && isCameraFree();
      const lines = mayMove ? frameCard(camera, frame, text) : linesFor(text, frame.w * camera.liveZoom.get());
      const circled = selector ? await findElement(cardId, selector, frame.h) : null;
      await writePenNote(card, camera.liveZoom, { lines, spoken: text, circled });
    }
  } finally {
    listening.abort();
  }
}

let playing: Promise<void> = Promise.resolve();

export function explainWithPen(steps: unknown, stage: PenStage): Promise<void> {
  playing = playing.then(() => playSteps(steps, stage)).catch(() => undefined);
  return playing;
}
