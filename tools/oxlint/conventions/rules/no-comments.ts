import { defineRule, type Comment } from "@oxlint/plugins";

const WHY = /^ why: \S/;
const DIRECTIVE = /^\/\s*<(?:reference|amd-)|^\*?\s*(?:@(?:vitest-environment|ts-(?:expect-error|ignore|nocheck|check)|public|vite-ignore|jsx\w*)\b|(?:oxlint|eslint|fallow)-|[#@]__(?:PURE|NO_SIDE_EFFECTS)__)/;
const TLA_TAG = /^\* @(?:fair|strongFair|always|eventually|alwaysEventually|leadsTo \w+) $/;
const LICENSE = /^!|@license\b|\bSPDX-License-Identifier:|\bCopyright\b/;

const isAllowed = ({ type, value, loc }: Comment): boolean =>
  type === "Shebang" ||
  (type === "Line" && WHY.test(value)) ||
  (type === "Block" && TLA_TAG.test(value)) ||
  (loc.start.line === loc.end.line && DIRECTIVE.test(value)) ||
  LICENSE.test(value);

export const noCommentsRule = defineRule({
  meta: {
    messages: {
      comment:
        "Comments go stale and agents copy them. Delete this one and put its fact in a name, a type or a test. If none of those can express it and someone would reintroduce a real bug without it, write one line: `// why: <the fact>`.",
    },
  },
  createOnce(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          if (!isAllowed(comment)) context.report({ node: comment, messageId: "comment" });
        }
      },
    };
  },
});
