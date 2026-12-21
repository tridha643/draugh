// Contract lock: snapshots status, key headers, and exact bodies across users, unauthenticated requests,
// and bad inputs. Record ONCE before any code changes; verify after every single optimization (idle & under load).
import { readFileSync, writeFileSync } from "node:fs";

const KEY_HEADERS = [
  "content-type",
  "cache-control",
  "x-desk-base-version",
  "x-content-type-options",
  "x-frame-options",
  "referrer-policy",
  "content-security-policy",
  "vary",
  "www-authenticate",
];

const RT_RE = /([?&]rt=)[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g;

const pickHeaders = (headers) => {
  const out = {};
  for (const name of KEY_HEADERS) {
    const val = headers.get(name);
    if (val !== null) out[name] = val;
  }
  return out;
};

const normalizeBody = (text, normalizeRt) => (normalizeRt ? text.replace(RT_RE, "$1<RT>") : text);

const assertRenderTokensPresent = (url, rawBody) => {
  const parsed = JSON.parse(rawBody);
  for (const card of parsed.cards ?? []) {
    if (!/[?&]rt=[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/.test(card.url)) {
      throw new Error(`Missing or malformed rt token in ${url} card ${card.id}: ${card.url}`);
    }
  }
};

const fetchCase = async (url, headers, normalizeRt = false) => {
  const res = await fetch(url, { headers });
  const rawBody = await res.text();
  if (normalizeRt && res.status === 200) assertRenderTokensPresent(url, rawBody);
  return {
    status: res.status,
    headers: pickHeaders(res.headers),
    hasEtag: res.headers.get("etag") !== null,
    body: normalizeBody(rawBody, normalizeRt),
  };
};

const fetchBoardJson = async (url, token) => {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`Failed to fetch ${url} for sandbox URLs: ${res.status}`);
  return res.json();
};

const hotPathSpecs = (mainBoard, altBoard, thirdBoard) => [
  { name: "board:main", path: "/v1/board", normalizeRt: true },
  { name: "board:alt", path: `/v1/board?board=${altBoard.id}`, normalizeRt: true },
  { name: "board:since", path: `/v1/board?board=${thirdBoard.id}&since=${thirdBoard.sinceMid}`, normalizeRt: true },
  { name: "workspace", path: "/v1/workspace" },
  { name: "feed:default", path: "/v1/feed" },
  { name: "feed:limit10", path: "/v1/feed?limit=10" },
  { name: "card:main:html", path: `/v1/cards/${mainBoard.cards[0].id}` },
  { name: "card:main:md:raw", path: `/v1/cards/${mainBoard.cards[1].id}?raw=1` },
  { name: "card:alt:code", path: `/v1/cards/${altBoard.cards[2].id}?board=${altBoard.id}` },
  { name: "card-history:main", path: `/v1/cards/${mainBoard.cards[0].id}/history?limit=10` },
  { name: "card-history:alt", path: `/v1/cards/${altBoard.cards[1].id}/history?board=${altBoard.id}&limit=5` },
  { name: "card-markdown:main:html", path: `/v1/cards/${mainBoard.cards[0].id}/markdown` },
  { name: "card-markdown:alt:md", path: `/v1/cards/${altBoard.cards[1].id}/markdown?board=${altBoard.id}` },
  { name: "board-history:main", path: "/v1/board/history?limit=20" },
  { name: "board-history:alt", path: `/v1/board/history?board=${altBoard.id}&limit=10` },
  { name: "marks:main:open", path: "/v1/marks" },
  { name: "marks:main:all", path: "/v1/marks?status=all&limit=25" },
  { name: "marks:alt:filtered", path: `/v1/marks?board=${altBoard.id}&cardId=${altBoard.cards[0].id}&authorKind=human` },
  { name: "annotations:main", path: "/v1/annotations" },
  { name: "annotations:alt:card", path: `/v1/annotations?board=${altBoard.id}&cardId=${altBoard.cards[0].id}&includeResolved=1` },
  { name: "trace:main", path: "/v1/trace?limit=25" },
  { name: "trace:alt", path: `/v1/trace?board=${altBoard.id}&limit=50` },
  { name: "kits", path: "/v1/kits" },
  { name: "health", path: "/health" },
];

const badInputCases = (apiUrl, rw) =>
  [
    ["bad:unknown-board", "/v1/board?board=does-not-exist"],
    ["bad:invalid-board-id", "/v1/board?board=INVALID!"],
    ["bad:missing-card", "/v1/cards/nonexistent-card"],
    ["bad:invalid-card-id", "/v1/cards/INVALID!ID"],
    ["bad:invalid-feed-limit", "/v1/feed?limit=9999"],
    ["bad:invalid-marks-status", "/v1/marks?status=bogus"],
    ["bad:invalid-board-history-limit", "/v1/board/history?limit=-5"],
    ["bad:invalid-trace-limit", "/v1/trace?limit=0"],
    ["bad:missing-card-history", "/v1/cards/nonexistent-card/history"],
    ["bad:missing-card-markdown", "/v1/cards/nonexistent-card/markdown"],
  ].map(([id, path]) => ({ id, url: `${apiUrl}${path}`, headers: rw, normalizeRt: false }));

const sandboxCases = (sandboxUrl, mainBoard, freshMain, freshAlt) => {
  const cases = [0, 1, 2, 3, 4, 6].map((idx) => {
    const card = freshMain.cards[idx];
    return { id: `sandbox:main:${card.id}:${card.kind}:night`, url: card.url, headers: {}, normalizeRt: false };
  });
  const altCard = freshAlt.cards[1];
  return [
    ...cases,
    { id: `sandbox:alt:${altCard.id}:${altCard.kind}:light`, url: `${altCard.url}&palette=light`, headers: {}, normalizeRt: false },
    { id: "sandbox:no-rt", url: `${sandboxUrl}/s/${mainBoard.cards[0].id}`, headers: {}, normalizeRt: false },
    { id: "sandbox:bad-rt", url: `${sandboxUrl}/s/${mainBoard.cards[0].id}?rt=invalid.signature`, headers: {}, normalizeRt: false },
    { id: "sandbox:bad-card-id", url: `${sandboxUrl}/s/INVALID!ID`, headers: {}, normalizeRt: false },
  ];
};

const buildContractCases = async (manifest) => {
  const { apiUrl, sandboxUrl, rwToken, roToken, humanHeader, boards } = manifest;
  const [mainBoard, altBoard, thirdBoard] = boards;
  const [freshMain, freshAlt] = await Promise.all([
    fetchBoardJson(`${apiUrl}/v1/board`, rwToken),
    fetchBoardJson(`${apiUrl}/v1/board?board=${altBoard.id}`, rwToken),
  ]);
  const authModes = [
    { name: "user1-rw", headers: { Authorization: `Bearer ${rwToken}` } },
    { name: "user2-ro", headers: { Authorization: `Bearer ${roToken}` } },
    { name: "human", headers: { ...humanHeader } },
    { name: "no-auth", headers: {} },
    { name: "bad-token", headers: { Authorization: "Bearer invalid-token-value" } },
  ];
  const authed = hotPathSpecs(mainBoard, altBoard, thirdBoard).flatMap((hp) =>
    authModes.map((auth) => ({
      id: `${hp.name}|${auth.name}`,
      url: `${apiUrl}${hp.path}`,
      headers: auth.headers,
      normalizeRt: Boolean(hp.normalizeRt),
    })),
  );
  return [
    ...authed,
    ...badInputCases(apiUrl, { Authorization: `Bearer ${rwToken}` }),
    ...sandboxCases(sandboxUrl, mainBoard, freshMain, freshAlt),
  ];
};

const assertCondition = (ok, message) => {
  if (!ok) throw new Error(message);
};

const verifyOneBoardEtagAndGzip = async (apiUrl, label, token, expectedBody) => {
  const first = await fetch(`${apiUrl}/v1/board`, {
    headers: { Authorization: `Bearer ${token}`, "Accept-Encoding": "gzip" },
  });
  const etag = first.headers.get("etag");
  const firstText = await first.text();
  assertCondition(first.ok && etag !== null, `Board ${label} missing ok/etag: ${first.status}`);
  const cond = await fetch(`${apiUrl}/v1/board`, {
    headers: { Authorization: `Bearer ${token}`, "If-None-Match": etag },
  });
  assertCondition(cond.status === 304, `Board ${label} expected 304 for matching ETag, got ${cond.status}`);
  assertCondition(normalizeBody(firstText, true) === expectedBody, `Board ${label} gzipped body differed!`);
};

const verifyBoardEtagAndGzip = async (manifest, actual) => {
  await verifyOneBoardEtagAndGzip(manifest.apiUrl, "rw", manifest.rwToken, actual["board:main|user1-rw"].body);
  await verifyOneBoardEtagAndGzip(manifest.apiUrl, "ro", manifest.roToken, actual["board:main|user2-ro"].body);
};

const checkField = (ok, message) => (ok ? [] : [message]);

const diffCase = (id, exp, act) => {
  if (!act) return [`[${id}] missing from actual`];
  return [
    ...checkField(exp.status === act.status, `[${id}] status: expected ${exp.status}, got ${act.status}`),
    ...checkField(exp.hasEtag === act.hasEtag, `[${id}] hasEtag: expected ${exp.hasEtag}, got ${act.hasEtag}`),
    ...checkField(JSON.stringify(exp.headers) === JSON.stringify(act.headers), `[${id}] headers mismatch`),
    ...checkField(exp.body === act.body, `[${id}] body mismatch (exp len=${exp.body.length}, act len=${act.body.length})`),
  ];
};

const diffSnapshots = (expected, actual) => {
  const expectedKeys = Object.keys(expected);
  const actualKeys = Object.keys(actual);
  const failures =
    expectedKeys.length === actualKeys.length
      ? []
      : [`Case count mismatch: expected ${expectedKeys.length}, got ${actualKeys.length}`];
  for (const id of expectedKeys) failures.push(...diffCase(id, expected[id], actual[id]));
  return failures;
};

export const runContract = async ({ manifest, snapshotPath, mode }) => {
  const cases = await buildContractCases(manifest);
  const actual = {};
  for (let i = 0; i < cases.length; i += 8) {
    const slice = cases.slice(i, i + 8);
    const results = await Promise.all(slice.map((c) => fetchCase(c.url, c.headers, c.normalizeRt)));
    for (let j = 0; j < slice.length; j += 1) actual[slice[j].id] = results[j];
  }
  await verifyBoardEtagAndGzip(manifest, actual);
  if (mode === "record") {
    writeFileSync(snapshotPath, `${JSON.stringify(actual, null, 2)}\n`);
    return { mode, cases: Object.keys(actual).length, ok: true };
  }
  const expected = JSON.parse(readFileSync(snapshotPath, "utf8"));
  const failures = diffSnapshots(expected, actual);
  return { mode, cases: Object.keys(expected).length, ok: failures.length === 0, failures };
};
