/**
 * Models two uploads at once on the Cloudflare host: `upload`, `store` and `evictLruForSize` in
 * `scripts/cloudflare/r2-assets.mjs`. R2 calls leave the Durable Object, so other requests run while one is pending. An
 * upload waits for its turn, so it starts only when no other upload is in progress.
 * The index is SQLite and synchronous. Each R2 call takes effect in one step and returns to the upload in another.
 *
 * Every asset is the same size and the budget holds two, so two uploads always fit. The code reads the index once before
 * it starts evicting, so the model keeps that list. Left out: reads, hashing, failed R2 calls, and a Durable Object restart.
 */
type Uploader = "a" | "b";
type Asset = "x" | "y" | "z";
interface Job {
  asset: Asset;
  evict: Asset[];
  step: "evicting" | "evicted" | "putting" | "put";
}

let bucket: Record<Asset, boolean> = { x: true, y: false, z: true };
/** Indexed assets, least recently used first. */
let index: Asset[] = ["x", "z"];
let jobs: Record<Uploader, Job | null> = { a: null, b: null };
let uploads = 0;
/** Assets whose upload returned a URL. */
let returned: Record<Asset, boolean> = { x: false, y: false, z: false };

const idle = () => jobs.a === null && jobs.b === null;

const touched = (asset: Asset) => [...index.filter((name) => name !== asset), asset];

export const startUpload = (by: Uploader, asset: Asset) => {
  if (!idle() || uploads === 3) return;
  uploads += 1;
  if (index.includes(asset)) {
    index = touched(asset);
    returned[asset] = true;
    return;
  }
  const evict = index.slice(0, Math.max(0, index.length - 1));
  jobs[by] = { asset, evict, step: evict.length === 0 ? "putting" : "evicting" };
};

export const bucketActs = (by: Uploader) => {
  const job = jobs[by];
  if (job === null) return;
  if (job.step === "evicting") {
    bucket[job.evict[0]] = false;
    jobs[by] = { ...job, step: "evicted" };
  } else if (job.step === "putting") {
    bucket[job.asset] = true;
    jobs[by] = { ...job, step: "put" };
  }
};

export const bucketAnswers = (by: Uploader) => {
  const job = jobs[by];
  if (job === null) return;
  if (job.step === "evicted") {
    index = index.filter((name) => name !== job.evict[0]);
    const evict = job.evict.slice(1);
    jobs[by] = { asset: job.asset, evict, step: evict.length === 0 ? "putting" : "evicting" };
  } else if (job.step === "put") {
    index = touched(job.asset);
    returned[job.asset] = true;
    jobs[by] = null;
  }
};

export const storageStaysWithinBudget = () => (bucket.x ? 1 : 0) + (bucket.y ? 1 : 0) + (bucket.z ? 1 : 0) <= 2;

/** In either order, two uploads leave both assets stored. A third upload may evict one of them. */
export const twoUploadsAreBothServed = () =>
  !idle() || uploads > 2 || ((!returned.x || bucket.x) && (!returned.y || bucket.y) && (!returned.z || bucket.z));

export const indexMatchesBucket = () =>
  !idle() || (bucket.x === index.includes("x") && bucket.y === index.includes("y") && bucket.z === index.includes("z"));
