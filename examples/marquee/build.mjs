import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { build } from "esbuild";

// Fetch only the pinned revision. Keep the upstream site and its dependencies out of the example.
const revision = "baf24bec7eda5b5dc554d18bc90abfd80eeb7ca7";
const source = resolve("node_modules/marquee-source");
const git = (...args) => execFileSync("git", ["-C", source, ...args]);
if (!existsSync(source + "/.git")) execFileSync("git", ["init", "-q", source]);
try {
  git("cat-file", "-e", revision);
} catch {
  git("fetch", "--depth=1", "https://github.com/danielpetho/3d-path-carousel.git", revision);
}
git("restore", "--source=" + revision, "--", "editor", "path-carousel", "LICENSE");
git("apply", "--unidiff-zero", resolve("editor.patch"));

const assets = Object.fromEntries(
  readdirSync("cards")
    .filter((name) => name.endsWith(".webp"))
    .map((file) => [file.slice(0, -5), "data:image/webp;base64," + readFileSync("cards/" + file, "base64")]),
);
const { outputFiles } = await build({
  entryPoints: ["main.jsx"],
  bundle: true,
  jsx: "automatic",
  alias: { "@": source },
  minify: true,
  legalComments: "inline",
  write: false,
  outfile: "bundle.js",
  define: { ASSETS: JSON.stringify(assets) },
});
const [js, css] = outputFiles;
const license = readFileSync(source + "/LICENSE", "utf8");
writeFileSync(
  "index.html",
  `<!doctype html><html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Draugh · Marquee</title>
<!-- ${license} -->
<style>${css.text}</style></head><body><div id="root"></div>
<script>${js.text.replaceAll(/<\/script/gi, "<\\/script")}</script></body></html>`,
);
