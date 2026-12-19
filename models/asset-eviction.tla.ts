/**
 * Models an upload that has to make room while agents write cards (`src/control/assets.ts`). `makeRoom` lists files and
 * reads every card body, which can take a while because it may open every board. Then it reads them again, picks the
 * unreferenced files and removes them. Picking from the first read instead deletes assets of cards saved meanwhile.
 *
 * The second read and the delete are one step here, but really take a few milliseconds. A card saved in between still
 * loses its asset. A lock wouldn't help: that card would be saved right after the delete, with the asset gone too.
 *
 * One lock serializes uploads, but card writes don't take it. The budget fits one file, so uploading one asset must
 * evict the other. A card counts here only if its asset was stored when the card was written. Left out: several boards,
 * and least-recently-served order, since only one file can ever be evicted.
 */
type Asset = "shot" | "chart";

let stored: { shot: boolean; chart: boolean } = { shot: true, chart: false };
let cards: { shot: boolean; chart: boolean } = { shot: false, chart: false };
let upload: Asset | null = null;

const otherThan = (asset: Asset): Asset => (asset === "shot" ? "chart" : "shot");

export const startUpload = (asset: Asset) => {
  if (upload !== null || stored[asset]) return;
  upload = asset;
};

export const evictAndStore = () => {
  if (upload === null) return;
  const other = otherThan(upload);
  const isFull = stored[other] && cards[other];
  if (!isFull) stored = { ...stored, [other]: false, [upload]: true };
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
