// why: two attempts for one capture can commit before the relay hears back. Not checked: routing, image bytes, event consumers or multiple Boards.
let attempts = 0;
let inFlight = 0;
let committed = { receipt: false, cards: 0, marks: 0, reviews: 0 };
let deliveredAt: number | null = null;

export const send = () => {
  if (deliveredAt !== null || attempts === 2) return;
  attempts += 1;
  inFlight += 1;
};

export const dropRequest = () => {
  if (inFlight > 0) inFlight -= 1;
};

export const submitHex = (lostReply: boolean) => {
  if (!inFlight) return;
  inFlight -= 1;
  if (!committed.receipt) {
    committed = {
      receipt: true,
      cards: committed.cards + 1,
      marks: committed.marks + 1,
      reviews: committed.reviews + 1,
    };
  }
  if (!lostReply) deliveredAt = attempts;
};

export const receiptIncludesEvidenceMarkAndReviewOnce = () =>
  committed.cards === committed.marks &&
  committed.marks === committed.reviews &&
  committed.reviews === (committed.receipt ? 1 : 0);

export const deliveryRequiresReceipt = () => deliveredAt === null || committed.receipt;

export const noRetryAfterDelivery = () => deliveredAt === null || attempts === deliveredAt;

export const onlySentRequestsCanFinish = () => inFlight >= 0 && inFlight <= attempts && attempts <= 2;
