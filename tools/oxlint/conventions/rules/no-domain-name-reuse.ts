import { readFileSync, readdirSync } from "node:fs";
import { defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

const DOMAIN = new URL("../../../../src/domain/", import.meta.url);

/** Every value `src/domain` exports, by name, with the file that defines it. */
const domainFileByName = new Map(
  readdirSync(DOMAIN).flatMap((file) =>
    readFileSync(new URL(file, DOMAIN), "utf8")
      .matchAll(/export (?:const|function) (\w+)/g)
      .map(([, name]) => [name, file] as const)
      .toArray(),
  ),
);

/** Ban a web module-level value that has the same name as a `src/domain` export. */
export const noDomainNameReuseRule = defineRule({
  meta: {
    messages: {
      domainNameReuse:
        "src/domain/{{file}} already exports `{{name}}`. If this is the same thing, delete it and import that one; if {{file}} imports effect or node:, first move the value to a dependency-free file such as src/domain/board-values.ts. If it differs on purpose, rename this one to say how.",
    },
  },
  createOnce(context) {
    const check = (node: ESTree.BindingIdentifier) => {
      const file = domainFileByName.get(node.name);
      if (file !== undefined) context.report({ node, messageId: "domainNameReuse", data: { name: node.name, file } });
    };
    return {
      ":matches(Program, ExportNamedDeclaration) > FunctionDeclaration > Identifier.id": check,
      ":matches(Program, ExportNamedDeclaration) > VariableDeclaration > VariableDeclarator > Identifier.id": check,
    };
  },
});
