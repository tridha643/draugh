/**
 * Models `send_test_card` (`sendTestCard` in `src/control/cards.ts`) from two agents while a human may delete the
 * welcome card. The call looks for the card, then commits it in a later transaction under the fixed idempotency key
 * "welcome", so a first send is two steps. Finding the card and answering is one.
 *
 * Left out: the 1,000-entry cap on stored keys, and edits to the card, which a reuse returns unchanged.
 */
type Agent = "claude" | "codex";

let isOnBoard = false;
let hasReceipt = { claude: false, codex: false };
let isCreating = { claude: false, codex: false };
let sends = 0;
let deletes = 0;
let lastAnswer: "none" | "card on board" | "card missing" | "refused" = "none";

export const findCard = (agent: Agent) => {
  if (isCreating[agent] || sends === 3) return;
  sends += 1;
  if (isOnBoard) lastAnswer = "card on board";
  else isCreating = { ...isCreating, [agent]: true };
};

export const commitCard = (agent: Agent) => {
  if (!isCreating[agent]) return;
  isCreating = { ...isCreating, [agent]: false };
  if (hasReceipt[agent]) lastAnswer = isOnBoard ? "card on board" : "card missing";
  else if (isOnBoard) lastAnswer = "refused";
  else {
    isOnBoard = true;
    hasReceipt = { ...hasReceipt, [agent]: true };
    lastAnswer = "card on board";
  }
};

export const deleteCard = () => {
  if (!isOnBoard || deletes === 2) return;
  isOnBoard = false;
  deletes += 1;
};

export const successMeansTheCardIsOnTheBoard = () => lastAnswer !== "card missing";

export const laterSendsReuseTheCard = () => lastAnswer !== "refused";
