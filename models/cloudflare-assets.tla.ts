// why: R2 calls leave the Durable Object, so each takes effect in one step and returns in another. Not checked: which files Cards use, reads, hashing, failed R2 calls and a Durable Object restart.
type Uploader = "a" | "b";
type Asset = "x" | "y" | "z";
interface Job {
  asset: Asset;
  evict: Asset[];
  step: "evicting" | "evicted" | "putting" | "put";
}

let bucket: Record<Asset, boolean> = { x: true, y: false, z: true };
let index: Asset[] = ["x", "z"];
let jobs: Record<Uploader, Job | null> = { a: null, b: null };
let uploads = 0;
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

export const twoUploadsAreBothServed = () =>
  !idle() || uploads > 2 || ((!returned.x || bucket.x) && (!returned.y || bucket.y) && (!returned.z || bucket.z));

export const indexMatchesBucket = () =>
  !idle() || (bucket.x === index.includes("x") && bucket.y === index.includes("y") && bucket.z === index.includes("z"));
