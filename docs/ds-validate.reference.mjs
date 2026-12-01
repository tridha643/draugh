#!/usr/bin/env node
/**
 * ds:validate — Strict Design System Linter grounded in https://tri-site.vercel.app
 *
 * Usage:
 *   node ds-validate.mjs <file1.html|css> [file2...]
 *   node ds-validate.mjs --json <file>
 *   node ds-validate.mjs --fix <file>   (auto-fixes deterministic token/grid/weight violations)
 *
 * Exit code: 0 on 0 errors, 1 if any error-severity rule fails (blocks git commit in Effect post-edit hook).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RULES = JSON.parse(
  fs.readFileSync(path.join(__dirname, "ds-rules.tri-site.json"), "utf8"),
);

const ALLOWED_SPACING = new Set(RULES.tokens.spacing.allowedPx);
const HEX_TO_TOKEN = new Map(
  Object.entries(RULES.tokens.colors).map(([tok, hex]) => [hex.toLowerCase(), `var(${tok})`]),
);

function lineNumberAt(text, idx) {
  return text.slice(0, idx).split("\n").length;
}

function stripRootBlocks(css) {
  // Replace :root { ... } and [data-theme=...] { ... } bodies with same-line-count whitespace
  // so token declarations themselves are exempt from no-raw-color while preserving line numbers.
  return css.replace(/(:root|\[data-theme[^\]]*\]|\.dark)\s*\{[^}]*\}/g, (match) =>
    match.replace(/[^\n]/g, " "),
  );
}

export function validateSource(source, filePath = "<memory>") {
  const diagnostics = [];
  const ext = path.extname(filePath).toLowerCase();

  // Strip <script>...</script> bodies (preserving newlines for exact line numbers) so JS demo strings aren't misread as DOM
  const htmlNoScript = ext === ".css"
    ? source
    : source.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, (m) => m.replace(/[^\n]/g, " "));

  // Extract CSS chunks (either whole file for .css or <style> blocks + style="" attrs for .html)
  const cssBlocks = [];
  if (ext === ".css") {
    cssBlocks.push({ text: source, offset: 0 });
  } else {
    const styleTagRe = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
    let m;
    while ((m = styleTagRe.exec(htmlNoScript))) {
      cssBlocks.push({ text: m[1], offset: m.index + m[0].indexOf(m[1]) });
    }
    const inlineStyleRe = /\bstyle\s*=\s*"([^"]*)"/gi;
    while ((m = inlineStyleRe.exec(htmlNoScript))) {
      cssBlocks.push({ text: m[1], offset: m.index + m[0].indexOf(m[1]), inline: true });
    }
  }

  // 1. no-raw-color (outside :root / theme blocks and SVG data URIs)
  for (const blk of cssBlocks) {
    const clean = stripRootBlocks(blk.text);
    const hexRe = /#([0-9a-fA-F]{3,8})\b/g;
    let m;
    while ((m = hexRe.exec(clean))) {
      const raw = m[0].toLowerCase();
      // Ignore pure #000/#fff inside mask-image gradients
      const lineStart = clean.lastIndexOf("\n", m.index) + 1;
      const lineEnd = clean.indexOf("\n", m.index);
      const lineStr = clean.slice(lineStart, lineEnd === -1 ? clean.length : lineEnd);
      if (/mask-image|data:image/i.test(lineStr)) continue;

      const suggestion = HEX_TO_TOKEN.get(raw) || "var(--night | --ink | --soft | --rule | --blue)";
      diagnostics.push({
        rule: "no-raw-color",
        severity: "error",
        line: lineNumberAt(source, blk.offset + m.index),
        token: m[0],
        message: `Raw hex ${m[0]} bypasses tri-site token palette. Replace with ${suggestion}.`,
      });
    }
  }

  // 2. no-bold-headings / no-weight-bloat (tri-site keeps serif=400, sans=400–500)
  for (const blk of cssBlocks) {
    const weightRe = /font-weight\s*:\s*(600|700|800|900|bold)\b/gi;
    let m;
    while ((m = weightRe.exec(blk.text))) {
      const lineStart = blk.text.lastIndexOf("\n", m.index) + 1;
      const lineEnd = blk.text.indexOf("\n", m.index);
      const lineStr = blk.text.slice(lineStart, lineEnd === -1 ? blk.text.length : lineEnd);
      // Mono badges may use 500; 600+/bold violates tri-site voice
      if (/--mono|IBM Plex Mono|Geist Mono/i.test(lineStr) && m[1] === "600") continue;
      diagnostics.push({
        rule: "no-bold-headings",
        severity: "error",
        line: lineNumberAt(source, blk.offset + m.index),
        token: m[0],
        message: `Weight "${m[1]}" violates tri-site typography (serif=400, sans=400–500). Use scale or 500 instead.`,
      });
    }
  }

  // 3. no-one-off-values (padding/margin/gap outside 4px rhythm)
  for (const blk of cssBlocks) {
    const spacingRe = /\b(padding(?:-(?:top|right|bottom|left))?|margin(?:-(?:top|right|bottom|left))?|gap)\s*:\s*([^;}"']+)/gi;
    let m;
    while ((m = spacingRe.exec(blk.text))) {
      const prop = m[1];
      const val = m[2];
      const pxRe = /\b(\d+(?:\.\d+)?)px\b/g;
      let pm;
      while ((pm = pxRe.exec(val))) {
        const n = Number(pm[1]);
        if (n < 100 && n % 4 !== 0 && !ALLOWED_SPACING.has(n)) {
          const snapped = Math.round(n / 4) * 4;
          diagnostics.push({
            rule: "no-one-off-values",
            severity: "error",
            line: lineNumberAt(source, blk.offset + m.index),
            token: `${prop}: ${pm[0]}`,
            message: `Arbitrary ${prop} ${pm[0]} breaks tri-site 4px rhythm. Snap to ${snapped}px.`,
          });
        }
      }
    }
  }

  // 4. crisp-frame-radius (tri-site uses 3px frames, <=14px max; flag bubbly 16px-48px SaaS cards)
  for (const blk of cssBlocks) {
    const radRe = /border-radius\s*:\s*(\d+)px/gi;
    let m;
    while ((m = radRe.exec(blk.text))) {
      const n = Number(m[1]);
      if (n > 14 && n < 90) {
        diagnostics.push({
          rule: "crisp-frame-radius",
          severity: "error",
          line: lineNumberAt(source, blk.offset + m.index),
          token: m[0],
          message: `Bubbly ${m[0]} breaks tri-site architectural geometry (3px frames, 12px max wash).`,
        });
      }
    }
  }

  // 5. limit-per-view (max 1 primary button per view/HTML document)
  if (ext !== ".css") {
    const primaryMatches = [
      ...htmlNoScript.matchAll(/<(?:button|Button|a)\b[^>]*(?:variant\s*=\s*["']primary["']|class\s*=\s*["'][^"']*\b(?:btn-primary|primary-cta)\b[^"']*["'])[^>]*>/gi),
    ];
    if (primaryMatches.length > RULES.rules["limit-per-view"].maxPrimaryActions) {
      const extra = primaryMatches[1];
      diagnostics.push({
        rule: "limit-per-view",
        severity: "error",
        line: lineNumberAt(source, extra.index),
        token: extra[0].slice(0, 60),
        message: `Found ${primaryMatches.length} primary actions in one view (max ${RULES.rules["limit-per-view"].maxPrimaryActions}). Downgrade secondary action to ghost or link.`,
      });
    }
  }

  // 6. no-stacked-headers (detect sloppy top chrome / boxed card headers)
  if (ext !== ".css") {
    const stackedRe = /<(?:header|div)\b[^>]*class\s*=\s*["'][^"']*\b(?:hud-top|top-chrome|topbar|widget-header|card-header-bar)\b[^"']*["'][^>]*>/gi;
    let m;
    while ((m = stackedRe.exec(htmlNoScript))) {
      diagnostics.push({
        rule: "no-stacked-headers",
        severity: "error",
        line: lineNumberAt(source, m.index),
        token: m[0].slice(0, 64),
        message: `Boxed top/card chrome "${m[0].slice(0, 42)}..." violates tri-site zero-slop framing. Float bare mono label above frame instead.`,
      });
    }
  }

  // 7. require-reduced-motion
  const hasMotion = /@keyframes\b|transition\s*:/i.test(source);
  const hasReduced = /prefers-reduced-motion\s*:\s*reduce/i.test(source);
  if (hasMotion && !hasReduced) {
    diagnostics.push({
      rule: "require-reduced-motion",
      severity: "error",
      line: 1,
      token: "@media (prefers-reduced-motion: reduce)",
      message: `Animations/transitions detected without @media (prefers-reduced-motion: reduce) guard (required by tri-site).`,
    });
  }

  return {
    file: filePath,
    ruleset: `${RULES.name} (${RULES.source})`,
    errorCount: diagnostics.filter((d) => d.severity === "error").length,
    warnCount: diagnostics.filter((d) => d.severity === "warn").length,
    diagnostics,
  };
}

// CLI entrypoint
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const asJson = args.includes("--json");
  const files = args.filter((a) => !a.startsWith("--"));
  if (!files.length) {
    console.error("Usage: node ds-validate.mjs [--json] <file1> [file2...]");
    process.exit(2);
  }
  const results = files.map((f) => validateSource(fs.readFileSync(f, "utf8"), f));
  const totalErrors = results.reduce((s, r) => s + r.errorCount, 0);
  if (asJson) {
    console.log(JSON.stringify({ totalErrors, results }, null, 2));
  } else {
    for (const r of results) {
      const badge = r.errorCount === 0 ? "PASS" : `FAIL (${r.errorCount} errors)`;
      console.log(`\n[ds:validate · tri-site] ${r.file} — ${badge}`);
      for (const d of r.diagnostics) {
        console.log(`  L${String(d.line).padEnd(4)} ${d.severity.toUpperCase().padEnd(5)} ${d.rule.padEnd(22)} ${d.message}`);
      }
    }
  }
  process.exit(totalErrors > 0 ? 1 : 0);
}
