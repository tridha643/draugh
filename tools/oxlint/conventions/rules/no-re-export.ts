import { defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

/** Ban `export … from`, and exporting a name this file imported. */
export const noReExportRule = defineRule({
  meta: {
    messages: {
      reExport:
        "This file re-exports {{name}} from '{{source}}', so readers land here instead of where it is defined. Delete the re-export and import {{name}} from the defining file in each file that uses it.",
    },
  },
  createOnce(context) {
    let imported: ReadonlyMap<string, string>;
    const report = (node: ESTree.Node, name: string, source: string | undefined) => {
      if (source !== undefined) context.report({ node, messageId: "reExport", data: { name, source } });
    };
    return {
      Program({ body }) {
        imported = new Map(
          body
            .filter((node) => node.type === "ImportDeclaration")
            .flatMap(({ specifiers, source }) => specifiers.map(({ local }) => [local.name, source.value] as const)),
        );
      },
      ExportAllDeclaration(node) {
        report(node, "everything", node.source.value);
      },
      "ExportDefaultDeclaration > Identifier"(node: ESTree.IdentifierReference) {
        report(node, node.name, imported.get(node.name));
      },
      ExportNamedDeclaration({ specifiers, source }) {
        for (const { local } of specifiers) {
          const name = context.sourceCode.getText(local);
          report(local, name, source?.value ?? imported.get(name));
        }
      },
    };
  },
});
