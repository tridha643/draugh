import { defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

/** Lowercase first letter and no second word: `commit`, not `commitHistory`, `Commit` or `COMMIT`. */
const ONE_WORD = /^(?!default$)[a-z][a-z0-9]*$/;

/** Require more than one word in an exported function or lowercase const. */
export const searchableExportNameRule = defineRule({
  meta: {
    messages: {
      oneWordExport:
        "Exported `{{name}}` is one word, so searching for it finds unrelated code. Rename it to two or three words, one from the domain (see CONTEXT.md): `commitHistory`, not `commit`.",
    },
  },
  createOnce(context) {
    const check = (node: ESTree.BindingIdentifier) => {
      if (ONE_WORD.test(node.name)) context.report({ node, messageId: "oneWordExport", data: { name: node.name } });
    };
    return {
      "ExportNamedDeclaration > FunctionDeclaration > Identifier.id": check,
      "ExportNamedDeclaration > VariableDeclaration > VariableDeclarator > Identifier.id": check,
      "ExportNamedDeclaration[exportKind='value'] > ExportSpecifier > Identifier.exported": check,
    };
  },
});
