import { eslintCompatPlugin } from "@oxlint/plugins";

import { noDomainNameReuseRule } from "./rules/no-domain-name-reuse.ts";
import { noReExportRule } from "./rules/no-re-export.ts";
import { searchableExportNameRule } from "./rules/searchable-export-name.ts";

/** Draugh's own conventions, checked in both `src` and `web/src`. */
const conventionsPlugin = eslintCompatPlugin({
  meta: { name: "conventions" },
  rules: {
    "no-domain-name-reuse": noDomainNameReuseRule,
    "no-re-export": noReExportRule,
    "searchable-export-name": searchableExportNameRule,
  },
});

export default conventionsPlugin;
