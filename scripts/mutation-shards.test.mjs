import { describe, expect, it } from "vitest";
import { planShards, shardArgs } from "./mutation-shards-lib.mjs";

const makeMutants = (entries, key) =>
  entries.flatMap(([value, count]) =>
    Array.from({ length: count }, (_, i) => ({
      mutant_id: `${value}-${i}`,
      file: key === "file" ? value : "src/a.ts",
      operator: key === "operator" ? value : "relational-operator",
      disposition: "planned",
    })),
  );

const makeFileOpMutants = (spec) =>
  spec.flatMap(([file, ops]) =>
    ops.flatMap(([operator, count]) =>
      Array.from({ length: count }, (_, i) => ({
        mutant_id: `${file}:${operator}:${i}`,
        file,
        operator,
        disposition: "planned",
      })),
    ),
  );

function assertExactChangedPartition(mutants, res) {
  const planned = mutants.filter((m) => m.disposition === "planned");
  expect(res.hasMutants).toBe(planned.length > 0);
  expect(res.total).toBe(planned.length);

  const seen = new Map();
  for (const shard of res.shards) {
    expect(shard.mode).toBe("changed");
    // Operator-filtered shards must target a single file so --operators never cross-filters files.
    if (shard.operators) expect(shard.paths).toHaveLength(1);

    const ops = shard.operators ? new Set(shard.operators.split(",")) : null;
    const matched = planned.filter(
      (m) => (shard.paths.length === 0 || shard.paths.includes(m.file)) && (!ops || ops.has(m.operator)),
    );
    expect(matched).toHaveLength(shard.count);
    for (const m of matched) {
      expect(seen.has(m.mutant_id)).toBe(false);
      seen.set(m.mutant_id, shard.id);
    }
  }
  expect(seen.size).toBe(planned.length);
}

describe("scripts/mutation-shards", () => {
  it("skips mutation jobs when there are no planned mutants", () => {
    const res = planShards({
      mutants: [
        { mutant_id: "1", file: "src/a.ts", operator: "logical-operator", disposition: "pruned_dead_code" },
      ],
    });
    expect(res).toEqual({ hasMutants: false, total: 0, shards: [] });
  });

  it("keeps small PRs at or below target in a single unsplit shard", () => {
    const mutants = makeMutants(
      [
        ["relational-operator", 12],
        ["logical-operator", 8],
      ],
      "operator",
    );
    const res = planShards({ mutants });
    expect(res).toEqual({
      hasMutants: true,
      total: 20,
      shards: [{ id: "1/1", mode: "changed", operators: "", paths: [], count: 20 }],
    });
    assertExactChangedPartition(mutants, res);
  });

  it("keeps an indivisible single-file single-operator PR in one unsplit shard", () => {
    const mutants = makeFileOpMutants([["src/a.ts", [["relational-operator", 45]]]]);
    const res = planShards({ mutants }, { mode: "changed", maxShards: 6, targetPerShard: 20 });
    expect(res).toEqual({
      hasMutants: true,
      total: 45,
      shards: [{ id: "1/1", mode: "changed", operators: "", paths: [], count: 45 }],
    });
    assertExactChangedPartition(mutants, res);
  });

  it("splits a single hot file across operator-sliced shards in deterministic LPT order", () => {
    const counts = [
      ["unary-operator", 2],
      ["relational-operator", 36],
      ["return-value", 24],
      ["logical-operator", 14],
      ["removed-call", 13],
      ["negate-condition", 6],
      ["optional-chaining", 5],
      ["boolean-literal", 3],
      ["string-literal", 3],
    ];
    const mutants = makeMutants(counts, "operator");
    const res = planShards({ mutants }, { mode: "changed", maxShards: 4, targetPerShard: 20 });
    expect(res).toEqual({
      hasMutants: true,
      total: 106,
      shards: [
        { id: "1/4", mode: "changed", operators: "relational-operator", paths: ["src/a.ts"], count: 36 },
        {
          id: "2/4",
          mode: "changed",
          operators: "logical-operator,optional-chaining,boolean-literal,unary-operator",
          paths: ["src/a.ts"],
          count: 24,
        },
        { id: "3/4", mode: "changed", operators: "return-value", paths: ["src/a.ts"], count: 24 },
        {
          id: "4/4",
          mode: "changed",
          operators: "removed-call,negate-condition,string-literal",
          paths: ["src/a.ts"],
          count: 22,
        },
      ],
    });
    assertExactChangedPartition(mutants, res);
  });

  it("packs small files into whole-file shards and splits hot files by operator with exact coverage", () => {
    const mutants = makeFileOpMutants([
      [
        "src/adapters/mcp/tools.ts",
        [
          ["relational-operator", 18],
          ["negate-condition", 14],
          ["return-value", 13],
          ["string-literal", 12],
          ["logical-operator", 8],
          ["optional-chaining", 6],
          ["removed-chain-link", 2],
          ["removed-call", 1],
          ["unary-operator", 1],
        ],
      ],
      [
        "src/control/marks.ts",
        [
          ["relational-operator", 18],
          ["optional-chaining", 8],
          ["logical-operator", 4],
          ["string-literal", 2],
          ["unary-operator", 1],
        ],
      ],
      [
        "src/domain/events.ts",
        [
          ["relational-operator", 8],
          ["negate-condition", 6],
          ["string-literal", 4],
          ["return-value", 2],
          ["logical-operator", 2],
          ["unary-operator", 1],
          ["arithmetic-operator", 1],
        ],
      ],
      [
        "src/domain/views.ts",
        [
          ["relational-operator", 2],
          ["return-value", 1],
        ],
      ],
      [
        "src/adapters/mcp/server.ts",
        [
          ["relational-operator", 2],
          ["return-value", 1],
        ],
      ],
      ["src/domain/projection.ts", [["string-literal", 1]]],
    ]);

    const res = planShards({ mutants });
    expect(res.shards).toHaveLength(9);
    expect(Math.max(...res.shards.map((s) => s.count))).toBeLessThanOrEqual(20);
    // Small files stay together in a single whole-file shard without --operators.
    expect(res.shards.at(-1)).toEqual({
      id: "9/9",
      mode: "changed",
      operators: "",
      paths: ["src/adapters/mcp/server.ts", "src/domain/views.ts", "src/domain/projection.ts"],
      count: 7,
    });
    assertExactChangedPartition(mutants, res);
  });

  it("keeps whole-file packing when hot files outnumber maxShards", () => {
    const mutants = makeFileOpMutants([
      ["src/a.ts", [["op1", 15], ["op2", 15]]],
      ["src/b.ts", [["op1", 15], ["op2", 15]]],
      ["src/c.ts", [["op1", 15], ["op2", 15]]],
      ["src/d.ts", [["op1", 15], ["op2", 15]]],
      ["src/e.ts", [["op1", 15], ["op2", 15]]],
    ]);
    const res = planShards({ mutants }, { mode: "changed", maxShards: 3, targetPerShard: 20 });
    expect(res).toEqual({
      hasMutants: true,
      total: 150,
      shards: [
        { id: "1/3", mode: "changed", operators: "", paths: ["src/a.ts", "src/d.ts"], count: 60 },
        { id: "2/3", mode: "changed", operators: "", paths: ["src/b.ts", "src/e.ts"], count: 60 },
        { id: "3/3", mode: "changed", operators: "", paths: ["src/c.ts"], count: 30 },
      ],
    });
    assertExactChangedPartition(mutants, res);
  });

  it("skips indivisible single-operator files and still splits other hot files", () => {
    const mutants = makeFileOpMutants([
      ["src/a.ts", [["relational-operator", 60]]],
      [
        "src/b.ts",
        [
          ["relational-operator", 12],
          ["negate-condition", 12],
          ["logical-operator", 8],
          ["return-value", 8],
        ],
      ],
    ]);
    const res = planShards({ mutants }, { mode: "changed", maxShards: 4, targetPerShard: 20 });
    expect(res).toEqual({
      hasMutants: true,
      total: 100,
      shards: [
        { id: "1/3", mode: "changed", operators: "", paths: ["src/a.ts"], count: 60 },
        { id: "2/3", mode: "changed", operators: "negate-condition,logical-operator", paths: ["src/b.ts"], count: 20 },
        { id: "3/3", mode: "changed", operators: "relational-operator,return-value", paths: ["src/b.ts"], count: 20 },
      ],
    });
    assertExactChangedPartition(mutants, res);
  });

  it("breaks ties deterministically by file path and operator list when shard counts match", () => {
    const mutants = makeFileOpMutants([
      ["src/z.ts", [["op-b", 12], ["op-a", 12]]],
      ["src/a.ts", [["op-b", 12], ["op-a", 12]]],
    ]);
    const res = planShards({ mutants }, { mode: "changed", maxShards: 4, targetPerShard: 15 });
    expect(res).toEqual({
      hasMutants: true,
      total: 48,
      shards: [
        { id: "1/4", mode: "changed", operators: "op-a", paths: ["src/a.ts"], count: 12 },
        { id: "2/4", mode: "changed", operators: "op-b", paths: ["src/a.ts"], count: 12 },
        { id: "3/4", mode: "changed", operators: "op-a", paths: ["src/z.ts"], count: 12 },
        { id: "4/4", mode: "changed", operators: "op-b", paths: ["src/z.ts"], count: 12 },
      ],
    });
    assertExactChangedPartition(mutants, res);

    // Also tie-break candidate selection when two hot files tie in count and budget allows promoting only one.
    const limited = planShards({ mutants }, { mode: "changed", maxShards: 3, targetPerShard: 15 });
    expect(limited).toEqual({
      hasMutants: true,
      total: 48,
      shards: [
        { id: "1/3", mode: "changed", operators: "", paths: ["src/z.ts"], count: 24 },
        { id: "2/3", mode: "changed", operators: "op-a", paths: ["src/a.ts"], count: 12 },
        { id: "3/3", mode: "changed", operators: "op-b", paths: ["src/a.ts"], count: 12 },
      ],
    });
    assertExactChangedPartition(mutants, limited);
  });

  it("stops splitting a hot file once remaining heavy shards are single operators or at target", () => {
    const mutants = makeFileOpMutants([
      [
        "src/a.ts",
        [
          ["relational-operator", 36],
          ["return-value", 10],
          ["logical-operator", 10],
        ],
      ],
    ]);
    // With maxShards: 6 and targetPerShard: 20, 2 shards produce [36 (1 op), 20 (2 ops at target)].
    // Neither bucket should expand further: 36 is a single operator and 20 is at target.
    const res = planShards({ mutants }, { mode: "changed", maxShards: 6, targetPerShard: 20 });
    expect(res).toEqual({
      hasMutants: true,
      total: 56,
      shards: [
        { id: "1/2", mode: "changed", operators: "relational-operator", paths: ["src/a.ts"], count: 36 },
        { id: "2/2", mode: "changed", operators: "logical-operator,return-value", paths: ["src/a.ts"], count: 20 },
      ],
    });
    assertExactChangedPartition(mutants, res);
  });

  it("picks the heaviest candidate across whole and split files before tie-breaking by path", () => {
    // At 3 shards: whole candidate is src/a.ts (25) and split candidate is src/z.ts (40).
    // Even though src/a.ts sorts alphabetically first and appears earlier, src/z.ts (40) must expand first.
    const heavierSplit = makeFileOpMutants([
      ["src/z.ts", [["op-1", 30], ["op-2", 20], ["op-3", 20]]],
      ["src/a.ts", [["op-1", 13], ["op-2", 12]]],
    ]);
    const res1 = planShards({ mutants: heavierSplit }, { mode: "changed", maxShards: 4, targetPerShard: 20 });
    expect(res1).toEqual({
      hasMutants: true,
      total: 95,
      shards: [
        { id: "1/4", mode: "changed", operators: "op-1", paths: ["src/z.ts"], count: 30 },
        { id: "2/4", mode: "changed", operators: "", paths: ["src/a.ts"], count: 25 },
        { id: "3/4", mode: "changed", operators: "op-2", paths: ["src/z.ts"], count: 20 },
        { id: "4/4", mode: "changed", operators: "op-3", paths: ["src/z.ts"], count: 20 },
      ],
    });
    assertExactChangedPartition(heavierSplit, res1);

    // At 3 shards: whole candidate is src/z.ts (30) and split candidate is src/a.ts (30).
    // Tied on count, src/a.ts must win over src/z.ts despite appearing later in candidates.
    const tiedCount = makeFileOpMutants([
      ["src/a.ts", [["op-1", 15], ["op-2", 15], ["op-3", 15], ["op-4", 15]]],
      ["src/z.ts", [["op-1", 15], ["op-2", 15]]],
    ]);
    const res2 = planShards({ mutants: tiedCount }, { mode: "changed", maxShards: 4, targetPerShard: 20 });
    expect(res2).toEqual({
      hasMutants: true,
      total: 90,
      shards: [
        { id: "1/4", mode: "changed", operators: "op-1,op-4", paths: ["src/a.ts"], count: 30 },
        { id: "2/4", mode: "changed", operators: "", paths: ["src/z.ts"], count: 30 },
        { id: "3/4", mode: "changed", operators: "op-2", paths: ["src/a.ts"], count: 15 },
        { id: "4/4", mode: "changed", operators: "op-3", paths: ["src/a.ts"], count: 15 },
      ],
    });
    assertExactChangedPartition(tiedCount, res2);
  });

  it("expands split-file shards deterministically when multiple split files tie in count", () => {
    const mutants = makeFileOpMutants([
      ["src/z.ts", [["op-1", 10], ["op-2", 10], ["op-3", 10]]],
      ["src/a.ts", [["op-1", 10], ["op-2", 10], ["op-3", 10]]],
    ]);
    const res = planShards({ mutants }, { mode: "changed", maxShards: 5, targetPerShard: 15 });
    expect(res).toEqual({
      hasMutants: true,
      total: 60,
      shards: [
        { id: "1/5", mode: "changed", operators: "op-1,op-3", paths: ["src/z.ts"], count: 20 },
        { id: "2/5", mode: "changed", operators: "op-1", paths: ["src/a.ts"], count: 10 },
        { id: "3/5", mode: "changed", operators: "op-2", paths: ["src/a.ts"], count: 10 },
        { id: "4/5", mode: "changed", operators: "op-3", paths: ["src/a.ts"], count: 10 },
        { id: "5/5", mode: "changed", operators: "op-2", paths: ["src/z.ts"], count: 10 },
      ],
    });
    assertExactChangedPartition(mutants, res);
  });

  it("uses default limits when options are omitted in changed and full modes", () => {
    const manyChangedFiles = Array.from({ length: 12 }, (_, i) => [
      `src/c-${String(i).padStart(2, "0")}.ts`,
      [
        ["op-a", 13],
        ["op-b", 12],
      ],
    ]);
    const changed = planShards({ mutants: makeFileOpMutants(manyChangedFiles) });
    expect(changed.shards).toHaveLength(10);
    expect(changed.shards[0]?.mode).toBe("changed");

    // 21 mutants across 2 files exceeds default target 20 -> 2 shards.
    const justOverTarget = planShards({
      mutants: makeFileOpMutants([
        ["src/a.ts", [["op-a", 11]]],
        ["src/b.ts", [["op-a", 10]]],
      ]),
    });
    expect(justOverTarget.shards).toHaveLength(2);

    const files = Array.from({ length: 20 }, (_, i) => [`src/f-${String(i).padStart(2, "0")}.ts`, 100]);
    const full = planShards({ mutants: makeMutants(files, "file") }, { mode: "all" });
    expect(full.shards).toHaveLength(16);
    expect(full.shards.every((s) => s.mode === "all" && s.operators === "")).toBe(true);

    // 120 mutants across 3 files uses default target 80 -> 2 shards (not 3).
    const smallFull = planShards(
      {
        mutants: makeMutants(
          [
            ["src/a.ts", 40],
            ["src/b.ts", 40],
            ["src/c.ts", 40],
          ],
          "file",
        ),
      },
      { mode: "all" },
    );
    expect(smallFull.shards).toHaveLength(2);
  });

  it("balances full-mode source files across shards", () => {
    const counts = [
      ["src/a.ts", 120],
      ["src/b.ts", 90],
      ["src/c.ts", 60],
      ["src/d.ts", 45],
      ["src/e.ts", 35],
    ];
    const res = planShards({ mutants: makeMutants(counts, "file") }, { mode: "all", maxShards: 3, targetPerShard: 80 });
    expect(res).toEqual({
      hasMutants: true,
      total: 350,
      shards: [
        { id: "1/3", mode: "all", operators: "", paths: ["src/a.ts"], count: 120 },
        { id: "2/3", mode: "all", operators: "", paths: ["src/b.ts", "src/e.ts"], count: 125 },
        { id: "3/3", mode: "all", operators: "", paths: ["src/c.ts", "src/d.ts"], count: 105 },
      ],
    });
  });

  it("builds fallow mutation args for diff-file, changed-since, and full shards", () => {
    expect(
      shardArgs(
        { id: "1/4", mode: "changed", operators: "logical-operator,return-value", paths: ["src/a.ts"], count: 30 },
        { diffFile: "/tmp/shard.diff" },
      ),
    ).toEqual([
      "mutation",
      "--diff-file",
      "/tmp/shard.diff",
      "--operators",
      "logical-operator,return-value",
      "--allow-side-effects",
      "--typecheck",
      "--verdicts",
      "mutation-verdicts.json",
      "--concurrency",
      "4",
    ]);
    expect(
      shardArgs(
        { id: "2/4", mode: "changed", operators: "", paths: ["src/b.ts", "src/c.ts"], count: 15 },
        { diffFile: "/tmp/whole.diff", concurrency: 2 },
      ),
    ).toEqual([
      "mutation",
      "--diff-file",
      "/tmp/whole.diff",
      "--allow-side-effects",
      "--typecheck",
      "--verdicts",
      "mutation-verdicts.json",
      "--concurrency",
      "2",
    ]);
    expect(
      shardArgs({ id: "1/2", mode: "changed", operators: "logical-operator,return-value", paths: [], count: 30 }),
    ).toEqual([
      "mutation",
      "--changed-since",
      "origin/main",
      "--operators",
      "logical-operator,return-value",
      "--allow-side-effects",
      "--typecheck",
      "--verdicts",
      "mutation-verdicts.json",
      "--concurrency",
      "4",
    ]);
    expect(
      shardArgs(
        { id: "1/1", mode: "changed", operators: "", paths: [], count: 5 },
        { changedSince: "HEAD~1", concurrency: 2 },
      ),
    ).toEqual([
      "mutation",
      "--changed-since",
      "HEAD~1",
      "--allow-side-effects",
      "--typecheck",
      "--verdicts",
      "mutation-verdicts.json",
      "--concurrency",
      "2",
    ]);
    expect(shardArgs({ id: "1/3", mode: "all", operators: "", paths: ["src/a.ts", "src/b.ts"], count: 40 })).toEqual([
      "mutation",
      "src/a.ts",
      "src/b.ts",
      "--allow-side-effects",
      "--typecheck",
      "--verdicts",
      "mutation-verdicts.json",
      "--concurrency",
      "4",
    ]);
  });
});
