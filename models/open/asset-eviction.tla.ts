/**
 * Models an upload that has to make room while agents write cards (`src/control/assets.ts`). `makeRoom` lists files,
 * reads every card body, and removes the unreferenced ones later, so it is two steps. One lock serializes uploads,
 * but card writes don't take it. The budget fits one file, so uploading one asset must evict the other.
 *
 * A card counts here only if its asset was stored when the card was written. An asset evicted before any card names
 * it follows the documented rule, so a card written after that is left out. Also left out: several boards, and
 * least-recently-served order, since only one file can ever be evicted.
 */
type Asset = "shot" | "chart";

let stored: { shot: boolean; chart: boolean } = { shot: true, chart: false };
let cards: { shot: boolean; chart: boolean } = { shot: false, chart: false };
let upload: { asset: Asset; evict: Asset | null } | null = null;

const otherThan = (asset: Asset): Asset => (asset === "shot" ? "chart" : "shot");

export const planUpload = (asset: Asset) => {
  if (upload !== null || stored[asset]) return;
  const other = otherThan(asset);
  if (stored[other] && cards[other]) return;
  upload = { asset, evict: stored[other] ? other : null };
};

export const evictAndStore = () => {
  if (upload === null) return;
  if (upload.evict !== null) stored = { ...stored, [upload.evict]: false };
  stored = { ...stored, [upload.asset]: true };
  upload = null;
};

export const writeCard = (asset: Asset) => {
  if (!stored[asset] || cards[asset]) return;
  cards = { ...cards, [asset]: true };
};

export const deleteCard = (asset: Asset) => {
  if (!cards[asset]) return;
  cards = { ...cards, [asset]: false };
};

export const referencedAssetsAreNeverEvicted = () => (!cards.shot || stored.shot) && (!cards.chart || stored.chart);

export const budgetHolds = () => !stored.shot || !stored.chart;
