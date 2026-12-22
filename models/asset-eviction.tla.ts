// why: the second read and the delete are one step here, but a card saved in the few milliseconds between them still loses its asset. Not checked: several Boards and least-recently-served order.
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
