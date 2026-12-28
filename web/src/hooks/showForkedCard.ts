import { phoneInsets } from "../engine/camera";
import type { PropsDraft } from "../engine/server-sync/cardPropsWriter";
import { unionBoundsOrNull } from "../engine/planeGeometry";
import { showForkNote } from "../primitives/forkNote";
import type { Card } from "../types";
import type { CardInsertionOptions } from "./cardInsertionOptions";
import { glideIntoView } from "./glideIntoView";

// why: the Card props panel opens on the right and would cover the forked Card.
const PROPS_PANEL_ROOM = 240;
// why: the note is written below the copy, and near the top edge its toolbar would drop down onto the note.
const FORK_NOTE_ROOM = 120;

export async function showForkedCard(options: CardInsertionOptions, source: Card, fork: Card, draft: PropsDraft | undefined): Promise<void> {
  const { stateRef, worldRef, cameraController, selectionState } = options;
  const tried = draft?.rev === source.rev ? draft : undefined;
  const panelRoom = draft && !phoneInsets(cameraController.viewport) ? PROPS_PANEL_ROOM : 0;
  const noteRoom = tried ? FORK_NOTE_ROOM : 0;
  const { x, y, w, h } = fork.frame;
  const pair = unionBoundsOrNull([source.frame, { x, y: y - noteRoom, w: w + panelRoom, h: h + 2 * noteRoom }]);
  if (pair) glideIntoView(cameraController, pair);
  await stateRef.current.refresh();
  selectionState.setSelection(new Set([fork.id]));
  if (tried) await showForkNote(worldRef.current, cameraController.liveZoom, fork.id, tried.declaration, tried.values);
}
