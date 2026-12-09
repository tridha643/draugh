import { parseTraceContent, type TraceStep } from "../../domain/trace.ts";
import { escapeHtml } from "../../domain/views.ts";

/** Step rows on the live `--desk-*` palette roles; the dot colour is the step's status. */
export const TRACE_CARD_CSS = `
.desk-trace{box-sizing:border-box;padding:14px 16px 16px;font:400 13px/1.45 var(--font-sans);color:var(--desk-ink)}
.desk-trace__head{display:flex;align-items:baseline;gap:10px;margin:0 0 10px}
.desk-trace__title{flex:1;min-width:0;margin:0;font:500 15px/1.3 var(--font-sans);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.desk-trace__count,.desk-trace__time{color:var(--desk-soft);font-size:12px;font-variant-numeric:tabular-nums;white-space:nowrap}
.desk-trace__download{color:var(--desk-accent);font-size:12px;white-space:nowrap}
.desk-trace__steps{margin:0;padding:0;list-style:none;border-top:1px solid var(--desk-rule)}
.desk-trace__step{border-bottom:1px solid var(--desk-rule)}
.desk-trace__row{display:flex;align-items:center;gap:8px;min-height:35px;padding:0 2px;list-style:none}
.desk-trace__row::-webkit-details-marker{display:none}
details>.desk-trace__row{cursor:pointer}
.desk-trace__dot{flex:none;width:7px;height:7px;border-radius:50%;background:var(--desk-rule)}
.desk-trace__dot[data-status=ok]{background:var(--color-text-success)}
.desk-trace__dot[data-status=error]{background:var(--color-text-danger)}
.desk-trace__dot[data-status=running]{background:var(--color-text-warning)}
.desk-trace__kind{flex:none;width:78px;color:var(--desk-soft);font-size:11px;letter-spacing:0.04em;text-transform:uppercase}
.desk-trace__label{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.desk-trace__step[data-kind=prompt] .desk-trace__label{font-weight:500}
.desk-trace__detail{margin:0 0 10px 17px;padding:8px 10px;max-height:320px;overflow:auto;border-radius:6px;background:var(--desk-surface);font:400 12px/1.5 var(--font-mono);white-space:pre-wrap;overflow-wrap:anywhere}
.desk-trace__empty{margin:0;color:var(--desk-soft)}
`;

/** `850ms` under a second, then seconds to one decimal. */
export const formatTraceDuration = (ms: number): string =>
  ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;

const stepRow = (step: TraceStep): string => {
  const time =
    step.durationMs === undefined
      ? ""
      : `<span class="desk-trace__time">${formatTraceDuration(step.durationMs)}</span>`;
  const cells = `<span class="desk-trace__dot" data-status="${step.status ?? "none"}"></span><span class="desk-trace__kind">${step.kind}</span><span class="desk-trace__label">${escapeHtml(step.title)}</span>${time}`;
  const body =
    step.detail === undefined
      ? `<div class="desk-trace__row">${cells}</div>`
      : `<details><summary class="desk-trace__row">${cells}</summary><pre class="desk-trace__detail">${escapeHtml(step.detail)}</pre></details>`;
  return `<li class="desk-trace__step" data-kind="${step.kind}">${body}</li>`;
};

/**
 * `trace` card body for `/s/:id` and PNG captures: a header with the step count, one row per inline step
 * (expandable when it has a detail), and a download link for `assetUrl`, with `/a/:id` on Draugh's main origin.
 */
export const renderTraceCard = (content: string, mainOrigin: string): string => {
  const { title, steps, assetUrl } = parseTraceContent(content);
  const href = assetUrl?.startsWith("/") === true ? `${mainOrigin}${assetUrl}` : assetUrl;
  const download =
    href === null
      ? ""
      : `<a class="desk-trace__download" href="${escapeHtml(href)}" download rel="noopener noreferrer">Download trace</a>`;
  const count = `${steps.length} ${steps.length === 1 ? "step" : "steps"}`;
  const list =
    steps.length === 0
      ? `<p class="desk-trace__empty">${href === null ? "No trace steps." : "Steps are in the downloadable trace."}</p>`
      : `<ol class="desk-trace__steps">${steps.map(stepRow).join("")}</ol>`;
  return `<section class="desk-trace"><header class="desk-trace__head"><h1 class="desk-trace__title">${escapeHtml(title ?? "Agent trace")}</h1><span class="desk-trace__count">${count}</span>${download}</header>${list}</section>`;
};
