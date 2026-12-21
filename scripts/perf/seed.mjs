// Seeds a running Draugh server (against a temporary Kyber Postgres) with realistic multi-board data.
// Uses only the public HTTP API so every table, history row, mark, canvas, trace, and grant matches production.
import { writeFileSync } from "node:fs";

const HUMAN_HEADER = { "Tailscale-User-Login": "owner@example.com" };
const CARD_KINDS = ["html", "md", "code", "diff", "json", "terminal", "trace", "html"];

const buildHeaders = (body, extraHeaders) => ({
  ...HUMAN_HEADER,
  ...(body === undefined ? {} : { "Content-Type": "application/json" }),
  ...extraHeaders,
});

const jsonReq = async (baseUrl, method, path, body, extraHeaders = {}) => {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: buildHeaders(body, extraHeaders),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} failed (${res.status}): ${text}`);
  return text === "" ? null : JSON.parse(text);
};

const sampleHtml = (boardIdx, cardIdx, rev) => `<!doctype html>
<html>
<head><style>
  main { display: grid; gap: 12px; padding: 20px; font-family: var(--font-sans); color: var(--color-text-primary); background: var(--color-background-secondary); }
  .metrics { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
  .tile { padding: 12px; border: 1px solid var(--color-border-tertiary); border-radius: 6px; }
</style></head>
<body>
<main data-draugh-target="summary-${boardIdx}-${cardIdx}">
  <h1>Board ${boardIdx} · Service Overview #${cardIdx} (rev ${rev})</h1>
  <p>Latency breakdown across regional gateways, connection pools, and serialization hot paths.</p>
  <section class="metrics">
    ${Array.from({ length: 12 }, (_, i) => `<div class="tile"><strong>Metric ${i + 1}</strong><span>${(12.4 + boardIdx + cardIdx * 0.7 + i * 1.3 + rev).toFixed(1)} ms</span></div>`).join("\n    ")}
  </section>
</main>
</body>
</html>`;

const sampleMarkdown = (boardIdx, cardIdx, rev) => `# Architecture Note ${boardIdx}-${cardIdx} (v${rev})

This document captures the **request lifecycle** and performance notes for board \`${boardIdx}\`, card \`${cardIdx}\`.

## Hot Path Observations

${Array.from(
  { length: 10 },
  (_, i) =>
    `- Step ${i + 1}: measure p95/p99 latency for shard \`s${boardIdx}-${i}\` under fixed arrival rate (${200 + i * 25} req/s).`,
).join("\n")}

\`\`\`ts
export const computeBudget = (samples: ReadonlyArray<number>): number => {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length * 0.99)] ?? 0;
};
\`\`\`
`;

const sampleCode = (boardIdx, cardIdx, rev) =>
  Array.from(
    { length: 45 },
    (_, i) =>
      `export const handler_${boardIdx}_${cardIdx}_${i} = (input: number): number => input * ${rev + 1} + ${i};`,
  ).join("\n");

const sampleDiff = (boardIdx, cardIdx, rev) => `--- a/src/service-${boardIdx}-${cardIdx}.ts
+++ b/src/service-${boardIdx}-${cardIdx}.ts
@@ -1,6 +1,5 @@
 export async function loadBatch(ids: readonly string[]) {
-  const out = [];
-  for (const id of ids) {
-    out.push(await fetchOne(id));
-  }
-  return out;
+  // revision ${rev}: fetch all rows in a single round trip
+  if (ids.length === 0) return [];
+  return fetchMany(ids);
 }
`;

const sampleJson = (boardIdx, cardIdx, rev) =>
  JSON.stringify(
    {
      board: boardIdx,
      card: cardIdx,
      rev,
      services: Array.from({ length: 18 }, (_, i) => ({
        name: `worker-${boardIdx}-${i}`,
        region: i % 2 === 0 ? "us-east-1" : "eu-west-1",
        p50Ms: Number((2.1 + i * 0.4).toFixed(2)),
        p95Ms: Number((7.5 + i * 0.9).toFixed(2)),
        p99Ms: Number((14.2 + i * 1.4).toFixed(2)),
        healthy: true,
      })),
    },
    null,
    2,
  );

const sampleTerminal = (boardIdx, cardIdx, rev) =>
  [
    `$ k6 run load.k6 --env BOARD=${boardIdx} --env CARD=${cardIdx} --env REV=${rev}`,
    "scenarios: (100.00%) 1 scenario, 64 max VUs, 30s max duration",
    ...Array.from(
      { length: 18 },
      (_, i) => `  [iter ${i + 1}] status=200 p50=${(3 + i * 0.2).toFixed(1)}ms p99=${(12 + i * 0.6).toFixed(1)}ms`,
    ),
    "checks.........................: 100.00%",
  ].join("\n");

const sampleTrace = (boardIdx, cardIdx, rev) =>
  JSON.stringify({
    version: 1,
    steps: Array.from({ length: 24 }, (_, i) => ({
      id: `t-${boardIdx}-${cardIdx}-${rev}-${i}`,
      kind: ["prompt", "reasoning", "tool", "message"][i % 4],
      title: `Step ${i + 1}: inspect route ${boardIdx}/${cardIdx} (rev ${rev})`,
      detail: `Measured latency breakdown for segment ${i + 1} with payload size ${512 + i * 64} bytes.`,
      at: new Date(Date.UTC(2026, 11, 20, 12, i % 60, i % 60)).toISOString(),
    })),
  });

const CONTENT_BY_KIND = {
  html: sampleHtml,
  md: sampleMarkdown,
  code: sampleCode,
  diff: sampleDiff,
  json: sampleJson,
  terminal: sampleTerminal,
  trace: sampleTrace,
};

const META_BY_KIND = {
  code: { language: "ts", filename: "service.ts" },
  diff: { diffLayout: "unified" },
  terminal: { cols: 100 },
};

const cardContent = (kind, boardIdx, cardIdx, rev) => (CONTENT_BY_KIND[kind] ?? sampleHtml)(boardIdx, cardIdx, rev);

const boardQueryStr = (boardId) => (boardId === "main" ? "" : `?board=${boardId}`);

const cardEdges = (cIdx, cardId) =>
  cIdx > 0 && cIdx % 4 !== 0 ? { edges: [{ from: `card-${String(cIdx).padStart(2, "0")}`, to: cardId }] } : {};

const cardMetaField = (kind) => (META_BY_KIND[kind] ? { meta: META_BY_KIND[kind] } : {});

const putCardRevision = (apiUrl, boardId, bIdx, cIdx, cardId, kind, rev, baseVersion) =>
  jsonReq(
    apiUrl,
    "PUT",
    `/v1/cards/${cardId}${boardQueryStr(boardId)}`,
    {
      kind,
      title: `${boardId} ${kind.toUpperCase()} #${cIdx + 1}`,
      content: cardContent(kind, bIdx, cIdx, rev),
      ...cardMetaField(kind),
      commitMessage: `iterate ${cardId} v${rev}`,
    },
    { "If-Match": baseVersion, "Idempotency-Key": `seed-${boardId}-${cardId}-v${rev}` },
  );

const seedCard = async (apiUrl, boardId, bIdx, cIdx) => {
  const cardId = `card-${String(cIdx + 1).padStart(2, "0")}`;
  const kind = CARD_KINDS[cIdx % CARD_KINDS.length];
  const frame = { x: (cIdx % 4) * 520, y: Math.floor(cIdx / 4) * 420, w: 460, h: 340, heightMode: "fixed" };
  let written = await jsonReq(
    apiUrl,
    "PUT",
    `/v1/cards/${cardId}${boardQueryStr(boardId)}`,
    {
      kind,
      title: `${boardId} ${kind.toUpperCase()} #${cIdx + 1}`,
      content: cardContent(kind, bIdx, cIdx, 1),
      frame,
      ...cardEdges(cIdx, cardId),
      ...cardMetaField(kind),
      commitMessage: `seed ${cardId} v1`,
    },
    { "If-None-Match": "*", "Idempotency-Key": `seed-${boardId}-${cardId}-v1` },
  );
  if (cIdx < 4) {
    written = await putCardRevision(apiUrl, boardId, bIdx, cIdx, cardId, kind, 2, written.baseVersion);
    written = await putCardRevision(apiUrl, boardId, bIdx, cIdx, cardId, kind, 3, written.baseVersion);
  }
  return { id: cardId, kind, baseVersion: written.baseVersion, rev: written.rev };
};

const humanMarkInk = (bIdx, mIdx) => ({
  strokes: [
    {
      id: `stroke-${bIdx}-${mIdx}`,
      size: 4,
      points: [
        { x: 10, y: 10, pressure: 0.5 },
        { x: 90, y: 30, pressure: 0.6 },
        { x: 140, y: 20, pressure: 0.4 },
      ],
    },
  ],
  shapes: [
    { id: `mshape-${bIdx}-${mIdx}`, shape: "rect", x: 12, y: 12, w: 120, h: 48, seed: 100 + mIdx, hachure: false },
  ],
});

const markPayload = (bIdx, mIdx, targetCard, isAgentNote) => ({
  text: isAgentNote
    ? `Agent note ${mIdx + 1} on ${targetCard.id}: verified invariants and cache key.`
    : `Review mark ${mIdx + 1} on ${targetCard.id}: tighten p99 tail latency here.`,
  target: {
    cardId: targetCard.id,
    x: (mIdx % 4) * 520 + 24,
    y: Math.floor((mIdx % 16) / 4) * 420 + 24,
    w: 180,
    h: 80,
    ref: { kind: "card", id: targetCard.id },
  },
  anchor: { x: (mIdx % 4) * 520 + 480, y: Math.floor((mIdx % 16) / 4) * 420 + 20 },
  ...(isAgentNote ? {} : humanMarkInk(bIdx, mIdx)),
});

const decorateHumanMark = async (apiUrl, bq, markId, mIdx, targetCardId, rwToken) => {
  if (mIdx % 3 === 0) {
    await jsonReq(
      apiUrl,
      "POST",
      `/v1/marks/${markId}/reply${bq}`,
      { status: "working", body: `Investigating trace for ${targetCardId}` },
      { Authorization: `Bearer ${rwToken}` },
    );
  }
  if (mIdx % 5 === 0) {
    await jsonReq(apiUrl, "POST", `/v1/marks/${markId}/resolve${bq}`, {});
  }
};

const seedMark = async (apiUrl, boardId, bIdx, mIdx, cards, rwToken) => {
  const bq = boardQueryStr(boardId);
  const targetCard = cards[mIdx % cards.length];
  const isAgentNote = mIdx % 4 === 3;
  const keyHeader = { "Idempotency-Key": `seed-mark-${boardId}-${mIdx}` };
  const headers = isAgentNote ? { Authorization: `Bearer ${rwToken}`, ...keyHeader } : keyHeader;
  const created = await jsonReq(apiUrl, "POST", `/v1/marks${bq}`, markPayload(bIdx, mIdx, targetCard, isAgentNote), headers);
  if (!isAgentNote) await decorateHumanMark(apiUrl, bq, created.id, mIdx, targetCard.id, rwToken);
  return created.id;
};

const seedBoardCanvasAndTrace = async (apiUrl, boardId, cards, rwToken) => {
  const bq = boardId === "main" ? "" : `?board=${boardId}`;
  const frames = Array.from({ length: 4 }, (_, fIdx) => ({
    id: `frame-${fIdx + 1}`,
    name: `Cluster ${fIdx + 1}`,
    x: -20,
    y: fIdx * 420 - 20,
    w: 2100,
    h: 390,
  }));
  const ink = Array.from({ length: 20 }, (_, sIdx) => {
    const x1 = (sIdx % 5) * 380 + 40;
    const y1 = Math.floor(sIdx / 5) * 420 + 40;
    return {
      id: `shape-${sIdx + 1}`,
      seed: 1000 + sIdx,
      kind: sIdx % 2 === 0 ? "rect" : "ellipse",
      x1,
      y1,
      x2: x1 + 140,
      y2: y1 + 72,
      color: "#2f3cff",
      cardId: cards[sIdx % cards.length].id,
      parentId: frames[Math.floor(sIdx / 5) % frames.length].id,
    };
  });
  await jsonReq(apiUrl, "PUT", `/v1/board/canvas${bq}`, { ink, frames });
  const primitives = Array.from({ length: 6 }, (_, pIdx) => ({
    id: `prim-${pIdx + 1}`,
    kind: "rect",
    x: pIdx * 240,
    y: 1740,
    w: 200,
    h: 64,
    text: `Stage ${pIdx + 1}`,
  }));
  await jsonReq(
    apiUrl,
    "POST",
    `/v1/canvas/primitives${bq}`,
    { action: "add", primitives },
    { Authorization: `Bearer ${rwToken}` },
  );
  const steps = Array.from({ length: 100 }, (_, tIdx) => ({
    id: `step-${boardId}-${tIdx + 1}`,
    kind: ["prompt", "reasoning", "tool", "message"][tIdx % 4],
    title: `[${boardId}] step ${tIdx + 1}: profile endpoint latency`,
    detail: `Captured timing samples and SQL query plan for iteration ${tIdx + 1} on board ${boardId}.`,
    at: new Date(Date.UTC(2026, 11, 20, 14, Math.floor(tIdx / 2), (tIdx * 7) % 60)).toISOString(),
  }));
  await jsonReq(
    apiUrl,
    "POST",
    `/v1/trace${bq}`,
    { source: `perf-${boardId}`, steps },
    { Authorization: `Bearer ${rwToken}` },
  );
};

const seedBoard = async (apiUrl, boardId, bIdx, rwToken) => {
  const bq = boardId === "main" ? "" : `?board=${boardId}`;
  const cards = [];
  for (let cIdx = 0; cIdx < 16; cIdx += 1) cards.push(await seedCard(apiUrl, boardId, bIdx, cIdx));
  const markIds = [];
  for (let mIdx = 0; mIdx < 16; mIdx += 1) markIds.push(await seedMark(apiUrl, boardId, bIdx, mIdx, cards, rwToken));
  await seedBoardCanvasAndTrace(apiUrl, boardId, cards, rwToken);
  const snap = await jsonReq(apiUrl, "GET", `/v1/board${bq}`);
  return {
    id: boardId,
    seq: snap.seq,
    sinceMid: Math.max(0, snap.seq - 8),
    cards: snap.cards.map((c) => ({
      id: c.id,
      kind: c.kind,
      baseVersion: c.baseVersion,
      rev: c.rev,
      sandboxUrl: c.url,
    })),
    markIds,
  };
};

const createBoards = async (apiUrl) => {
  const projAlpha = await jsonReq(apiUrl, "POST", "/v1/projects", { id: "alpha", name: "Alpha Services" });
  const projBeta = await jsonReq(apiUrl, "POST", "/v1/projects", { id: "beta", name: "Beta Platform" });
  const specs = [
    { id: "main", projectId: "default", name: "Main", settled: false },
    { id: "api-gateway", projectId: projAlpha.id, name: "API Gateway", settled: false },
    { id: "billing-core", projectId: projAlpha.id, name: "Billing Core", settled: false },
    { id: "auth-edge", projectId: projAlpha.id, name: "Auth Edge", settled: false },
    { id: "search-index", projectId: projBeta.id, name: "Search Index", settled: false },
    { id: "telemetry", projectId: projBeta.id, name: "Telemetry", settled: false },
    { id: "storage-pool", projectId: projBeta.id, name: "Storage Pool", settled: false },
    { id: "design-review", projectId: "default", name: "Design Review", settled: false },
    { id: "archived-q3", projectId: projBeta.id, name: "Archived Q3", settled: true },
  ];
  for (const spec of specs) {
    if (spec.id === "main") continue;
    await jsonReq(apiUrl, "POST", "/v1/boards", { id: spec.id, projectId: spec.projectId, name: spec.name });
    if (spec.settled) await jsonReq(apiUrl, "PATCH", `/v1/boards/${spec.id}`, { settled: true });
  }
  return specs.filter((b) => !b.settled).map((b) => b.id);
};

const enrollAgent = async (apiUrl, name, label, scopes) => {
  const started = await jsonReq(apiUrl, "POST", "/auth/enroll", {
    name,
    label,
    host: "perf.local",
    requestedScopes: scopes,
  });
  await jsonReq(apiUrl, "POST", "/auth/approve", { userCode: started.userCode, scopes });
  const polled = await jsonReq(apiUrl, "GET", `/auth/enroll/${started.enrollmentId}`);
  if (!polled?.token) throw new Error(`Enrollment did not return token for ${name}@${label}`);
  return polled.token;
};

export const seedServer = async ({ apiUrl, sandboxUrl, manifestPath }) => {
  const rwToken = await enrollAgent(apiUrl, "agent-rw", "perf", ["read", "write"]);
  const roToken = await enrollAgent(apiUrl, "agent-ro", "perf", ["read"]);
  const activeBoards = await createBoards(apiUrl);
  const boards = [];
  for (let bIdx = 0; bIdx < activeBoards.length; bIdx += 1) {
    boards.push(await seedBoard(apiUrl, activeBoards[bIdx], bIdx, rwToken));
  }
  const manifest = {
    apiUrl,
    sandboxUrl,
    rwToken,
    roToken,
    humanHeader: HUMAN_HEADER,
    boards,
  };
  if (manifestPath) writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
};
