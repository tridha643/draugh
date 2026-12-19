/**
 * Models `send_test_card` (`sendTestCard` in `src/control/cards.ts`) from two agents while a human may delete the
 * welcome card. The call looks for the card, then creates it in a later transaction, so a first send is two steps.
 * Finding the card and answering is one. If another agent created the card in between, the create is refused and the
 * call looks again.
 *
 * Left out: edits to the card, which a reuse returns unchanged.
 */
type Agent = "claude" | "codex";

let isOnBoard = false;
let calls: { claude: "idle" | "looking" | "creating"; codex: "idle" | "looking" | "creating" } = {
  claude: "idle",
  codex: "idle",
};
let sends = 0;
let creates = 0;
let deletes = 0;
let lastAnswer: "none" | "card on board" | "card missing" = "none";

const answer = (agent: Agent) => {
  calls = { ...calls, [agent]: "idle" };
  lastAnswer = isOnBoard ? "card on board" : "card missing";
};

export const send = (agent: Agent) => {
  if (calls[agent] !== "idle" || sends === 3) return;
  sends += 1;
  calls = { ...calls, [agent]: "looking" };
};

export const findCard = (agent: Agent) => {
  if (calls[agent] !== "looking") return;
  if (isOnBoard) answer(agent);
  else calls = { ...calls, [agent]: "creating" };
};

export const createCard = (agent: Agent) => {
  if (calls[agent] !== "creating") return;
  if (isOnBoard) {
    calls = { ...calls, [agent]: "looking" };
    return;
  }
  isOnBoard = true;
  creates += 1;
  answer(agent);
};

export const deleteCard = () => {
  if (!isOnBoard || deletes === 2) return;
  isOnBoard = false;
  deletes += 1;
};

export const successMeansTheCardIsOnTheBoard = () => lastAnswer !== "card missing";

export const laterSendsReuseTheCard = () => creates === deletes + (isOnBoard ? 1 : 0);
