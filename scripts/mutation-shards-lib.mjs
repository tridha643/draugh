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

function shardLimit(mode, maxShards, targetPerShard) {
  return {
    limit: maxShards ?? (mode === "all" ? 16 : 10),
    target: targetPerShard ?? (mode === "all" ? 80 : 20),
  };
}

function groupByFile(mutants) {
  const files = new Map();
  for (const mutant of mutants) {
    let entry = files.get(mutant.file);
    if (!entry) {
      entry = { file: mutant.file, count: 0, operators: new Map() };
      files.set(mutant.file, entry);
    }
    entry.count += 1;
    entry.operators.set(mutant.operator, (entry.operators.get(mutant.operator) ?? 0) + 1);
  }
  return [...files.values()];
}

function collectWholeCandidates(wholeFiles, wholeSlots, byPath, target) {
  const buckets = packBuckets(
    wholeFiles.map((entry) => [entry.file, entry.count]),
    wholeSlots,
  );
  const candidates = [];
  for (const bucket of buckets) {
    if (bucket.count <= target) continue;
    if (bucket.items.length !== 1) {
      candidates.push({ count: bucket.count, tieKey: bucket.items[0] });
    } else if (byPath.get(bucket.items[0]).operators.size !== 1) {
      candidates.push({ count: bucket.count, file: bucket.items[0], tieKey: bucket.items[0] });
    }
  }
  return candidates;
}

function collectSplitCandidates(splitFiles, target) {
  const candidates = [];
  for (const split of splitFiles) {
    const buckets = packBuckets(split.entry.operators.entries(), split.slots);
    for (const bucket of buckets) {
      if (bucket.count > target && bucket.items.length !== 1) {
        candidates.push({ count: bucket.count, split, tieKey: split.entry.file });
      }
    }
  }
  return candidates;
}

function pickHeaviestCandidate(candidates) {
  candidates.sort((a, b) => b.count - a.count || a.tieKey.localeCompare(b.tieKey));
  return candidates[0];
}

function buildChangedShards(wholeFiles, wholeSlots, splitFiles) {
  const raw = [];
  const wholeBuckets = packBuckets(
    wholeFiles.map((entry) => [entry.file, entry.count]),
    wholeSlots,
  );
  for (const bucket of wholeBuckets) {
    raw.push({ mode: "changed", operators: "", paths: bucket.items, count: bucket.count });
  }
  for (const split of splitFiles) {
    const buckets = packBuckets(split.entry.operators.entries(), split.slots);
    for (const bucket of buckets) {
      raw.push({
        mode: "changed",
        operators: bucket.items.join(","),
        paths: [split.entry.file],
        count: bucket.count,
      });
    }
  }
  raw.sort(
    (a, b) =>
      b.count - a.count || a.paths[0].localeCompare(b.paths[0]) || a.operators.localeCompare(b.operators),
  );
  return raw.map((shard, index) => ({ id: `${index + 1}/${raw.length}`, ...shard }));
}

function planChangedShards(planned, { limit, target }) {
  const wholeFiles = groupByFile(planned);
  const byPath = new Map(wholeFiles.map((entry) => [entry.file, entry]));
  const splitFiles = [];
  let wholeSlots = 1;
  let totalShards = 1;

  while (totalShards !== limit) {
    const next = pickHeaviestCandidate([
      ...collectWholeCandidates(wholeFiles, wholeSlots, byPath, target),
      ...collectSplitCandidates(splitFiles, target),
    ]);
    if (!next) break;
    if (next.split) {
      next.split.slots += 1;
    } else if (next.file) {
      const idx = wholeFiles.findIndex((entry) => entry.file === next.file);
      const [entry] = wholeFiles.splice(idx, 1);
      splitFiles.push({ entry, slots: 2 });
      wholeSlots -= 1;
    } else {
      wholeSlots += 1;
    }
    totalShards += 1;
  }

  if (totalShards === 1) {
    return [{ id: "1/1", mode: "changed", operators: "", paths: [], count: planned.length }];
  }
  return buildChangedShards(wholeFiles, wholeSlots, splitFiles);
}

function planAllShards(planned, { limit, target }) {
  const counts = new Map();
  for (const mutant of planned) {
    counts.set(mutant.file, (counts.get(mutant.file) ?? 0) + 1);
  }
  const shardCount = Math.min(limit, counts.size, Math.ceil(planned.length / target));
  const buckets = packBuckets(counts.entries(), shardCount);
  return buckets.map((bucket, index) => ({
    id: `${index + 1}/${buckets.length}`,
    mode: "all",
    operators: "",
    paths: bucket.items,
    count: bucket.count,
  }));
}

/** Turns a `fallow mutation --plan --format json` payload into balanced CI shards. */
export function planShards(plan, { mode, maxShards, targetPerShard } = {}) {
  const planned = plan.mutants.filter((mutant) => mutant.disposition === "planned");
  const total = planned.length;
  if (total === 0) return { hasMutants: false, total: 0, shards: [] };

  const limits = shardLimit(mode, maxShards, targetPerShard);
  const shards = mode === "all" ? planAllShards(planned, limits) : planChangedShards(planned, limits);
  return { hasMutants: true, total, shards };
}

/** Builds the `fallow mutation` argument list for one shard. */
export function shardArgs(shard, { changedSince = "origin/main", concurrency = 4, diffFile } = {}) {
  const args = ["mutation"];
  if (shard.mode === "all") {
    args.push(...shard.paths);
  } else {
    if (diffFile) {
      args.push("--diff-file", diffFile);
    } else {
      args.push("--changed-since", changedSince);
    }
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
