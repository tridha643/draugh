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

describe("scripts/mutation-shards", () => {
  it("skips mutation jobs when there are no planned mutants", () => {
    const res = planShards({
      mutants: [
        { mutant_id: "1", file: "src/a.ts", operator: "logical-operator", disposition: "pruned_dead_code" },
      ],
    });
    expect(res).toEqual({ hasMutants: false, total: 0, shards: [] });
  });

  it("keeps small PRs in a single unsplit shard with default options", () => {
    const plan = {
      mutants: makeMutants(
        [
          ["relational-operator", 8],
          ["logical-operator", 6],
        ],
        "operator",
      ),
    };
    expect(planShards(plan)).toEqual({
      hasMutants: true,
      total: 14,
      shards: [{ id: "1/1", mode: "changed", operators: "", paths: [], count: 14 }],
    });
  });

  it("balances changed-mode operators in LPT order with deterministic tie-breaking", () => {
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
    const res = planShards(
      { mutants: makeMutants(counts, "operator") },
      { mode: "changed", maxShards: 4, targetPerShard: 20 },
    );
    expect(res).toEqual({
      hasMutants: true,
      total: 106,
      shards: [
        { id: "1/4", mode: "changed", operators: "relational-operator", paths: [], count: 36 },
        { id: "2/4", mode: "changed", operators: "return-value", paths: [], count: 24 },
        { id: "3/4", mode: "changed", operators: "logical-operator,optional-chaining,boolean-literal,unary-operator", paths: [], count: 24 },
        { id: "4/4", mode: "changed", operators: "removed-call,negate-condition,string-literal", paths: [], count: 22 },
      ],
    });
  });

  it("uses default limits when options are omitted in changed and full modes", () => {
    const ops = Array.from({ length: 8 }, (_, i) => [`op-${i}`, 25]);
    const changed = planShards({ mutants: makeMutants(ops, "operator") });
    expect(changed.shards).toHaveLength(6);
    expect(changed.shards[0]?.mode).toBe("changed");

    const files = Array.from({ length: 20 }, (_, i) => [`src/f-${String(i).padStart(2, "0")}.ts`, 100]);
    const full = planShards({ mutants: makeMutants(files, "file") }, { mode: "all" });
    expect(full.shards).toHaveLength(16);
    expect(full.shards.every((s) => s.mode === "all" && s.operators === "")).toBe(true);

    // 120 mutants across 3 files uses default target 80 -> 2 shards (not 3).
    const smallFull = planShards(
      { mutants: makeMutants([["src/a.ts", 40], ["src/b.ts", 40], ["src/c.ts", 40]], "file") },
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

  it("builds fallow mutation args for changed and full shards", () => {
    expect(shardArgs({ id: "1/2", mode: "changed", operators: "logical-operator,return-value", paths: [], count: 30 })).toEqual([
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
    expect(shardArgs({ id: "1/1", mode: "changed", operators: "", paths: [], count: 5 }, { changedSince: "HEAD~1", concurrency: 2 })).toEqual([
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
