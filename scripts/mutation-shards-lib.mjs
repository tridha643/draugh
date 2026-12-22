/** Pure helpers for planning and invoking balanced Fallow mutation shards. */

/** Bin-packs weighted `[key, count]` items into balanced buckets (LPT). */
function packBuckets(entries, shardCount) {
  const sorted = [...entries].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const buckets = Array.from({ length: shardCount }, () => ({ items: [], count: 0 }));
  for (const [key, count] of sorted) {
    const bucket = buckets.reduce((best, cur) => (cur.count < best.count ? cur : best));
    bucket.items.push(key);
    bucket.count += count;
  }
  return buckets;
}

function countByKey(mutants, mode) {
  const counts = new Map();
  for (const mutant of mutants) {
    const key = mode === "all" ? mutant.file : mutant.operator;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

function shardLimit(mode, maxShards, targetPerShard) {
  return {
    limit: maxShards ?? (mode === "all" ? 16 : 6),
    target: targetPerShard ?? (mode === "all" ? 80 : 20),
  };
}

/** Turns a `fallow mutation --plan --format json` payload into balanced CI shards. */
export function planShards(plan, { mode = "changed", maxShards, targetPerShard } = {}) {
  const planned = plan.mutants.filter((mutant) => mutant.disposition === "planned");
  const total = planned.length;
  if (total === 0) return { hasMutants: false, total: 0, shards: [] };

  const counts = countByKey(planned, mode);
  const { limit, target } = shardLimit(mode, maxShards, targetPerShard);
  const shardCount = Math.min(limit, counts.size, Math.ceil(total / target));

  if (mode === "changed" && shardCount === 1) {
    return {
      hasMutants: true,
      total,
      shards: [{ id: "1/1", mode: "changed", operators: "", paths: [], count: total }],
    };
  }

  const buckets = packBuckets(counts.entries(), shardCount);
  const shards = buckets.map((bucket, index) => ({
    id: `${index + 1}/${buckets.length}`,
    mode,
    operators: mode === "changed" ? bucket.items.join(",") : "",
    paths: mode === "all" ? bucket.items : [],
    count: bucket.count,
  }));
  return { hasMutants: true, total, shards };
}

/** Builds the `fallow mutation` argument list for one shard. */
export function shardArgs(shard, { changedSince = "origin/main", concurrency = 4 } = {}) {
  const args = ["mutation"];
  if (shard.mode === "all") {
    args.push(...shard.paths);
  } else {
    args.push("--changed-since", changedSince);
    if (shard.operators) args.push("--operators", shard.operators);
  }
  args.push(
    "--allow-side-effects",
    "--typecheck",
    "--verdicts",
    "mutation-verdicts.json",
    "--concurrency",
    String(concurrency),
  );
  return args;
}
