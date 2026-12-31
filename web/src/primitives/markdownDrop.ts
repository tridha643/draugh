import type { DomJournal } from "../engine/gesture";
import type { Card } from "../types";

type Drop = (event: React.PointerEvent, item: Card | string | undefined, preview?: DomJournal) => boolean;
export const markdownEditors = new Map<HTMLElement, Drop>();
