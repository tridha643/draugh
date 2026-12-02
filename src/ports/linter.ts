import { Context, type Effect } from "effect";
import type { LintReport } from "../domain/api.ts";

/** Silent agent-side `ds:validate`; never surfaced in the human UI. */
export interface DesignLinterShape {
  readonly lint: (source: string, fileName: string) => Effect.Effect<LintReport>;
}

export class DesignLinter extends Context.Service<DesignLinter, DesignLinterShape>()(
  "draugh/ports/linter/DesignLinter",
) {}
