// why: one Card, one verified pick, another tool that takes the same pick (Comment or Inspect, where text edit is idle), save, undo and one competing revision. DOM events, parsing, transport failures and Board refresh are outside the model.
type Phase = "idle" | "armed" | "reading" | "preview" | "saving" | "saved" | "undoing" | "closed";
let phase: Phase = "idle";
let version = 1;
let guard = 0;
let text = "before";
let competing = false;
let picked = false;
let confirmed = false;
let undoRequested = false;
let writes = 0;

export const startEdit = () => {
  if (phase === "idle") phase = "armed";
};

export const chooseOtherTool = () => {
  if (phase === "armed") phase = "idle";
};

export const sandboxPicks = () => {
  if (phase === "armed") {
    picked = true;
    phase = "reading";
  }
};

export const resolvePick = () => {
  if (phase !== "reading") return;
  guard = version;
  phase = version === 1 ? "preview" : "closed";
};

export const cancel = () => {
  if (["armed", "reading", "preview", "saved"].includes(phase)) phase = "closed";
};

export const confirm = () => {
  if (phase !== "preview") return;
  confirmed = true;
  phase = "saving";
};

export const undo = () => {
  if (phase !== "saved") return;
  undoRequested = true;
  phase = "undoing";
};

export const saveLands = () => {
  if (phase !== "saving") return;
  if (guard !== version) {
    phase = "closed";
    return;
  }
  writes += 1;
  version += 1;
  guard = version;
  text = "after";
  phase = "saved";
};

export const undoLands = () => {
  if (phase !== "undoing") return;
  phase = "closed";
  if (guard !== version) return;
  writes += 1;
  version += 1;
  text = "before";
};

export const otherWriter = () => {
  if (competing) return;
  competing = true;
  version += 1;
  text = "other";
};

export const onlyConfirmedWrites = () => writes <= Number(confirmed) + Number(undoRequested);
export const noLostUpdate = () => !competing || text === "other";
export const exactUndo = () => competing || writes !== 2 || text === "before";
export const undoUsesSaveReceipt = () => phase !== "saved" || guard === 2;
export const previewRequiresPick = () => phase !== "preview" || picked;
export const confirmRequiresPreview = () => !confirmed || (picked && guard > 0);
export const undoRequiresSave = () => !undoRequested || writes > 0;
export const eachWriteHasOneRevision = () => version === 1 + writes + Number(competing);
