import { isObj } from "../loose";
import { readString, toArray } from "./wireFields";

export interface PenStep {
  readonly cardId: string;
  readonly text: string;
  readonly selector: string;
}

export function penStepsOf(steps: unknown): readonly PenStep[] {
  return toArray(steps).filter(isObj).map((step) => ({
    cardId: readString(step.cardId, ""),
    text: readString(step.text, ""),
    selector: readString(step.selector, ""),
  }));
}
