import { Context, type Effect } from "effect";
import type { LintReport } from "../domain/api.ts";
import type { CardKind, HeightMode } from "../domain/board.ts";

/** One agent card write as the contract checks see it: content plus the frame it will land in. */
export interface LintTarget {
  readonly kind: CardKind;
  readonly source: string;
  readonly fileName: string;
  readonly frameW: number;
  readonly heightMode: HeightMode;
}

/** Silent agent-side `ds:validate` and card contract; never surfaced in the human UI. */
export interface DesignLinterShape {
  readonly lint: (target: LintTarget) => Effect.Effect<LintReport>;
}

export class DesignLinter extends Context.Service<DesignLinter, DesignLinterShape>()(
  "draugh/ports/linter/DesignLinter",
) {}
