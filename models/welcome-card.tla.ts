// why: the call looks for the card before a later transaction creates it, so a first send is two steps. Not checked: edits to the card.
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
