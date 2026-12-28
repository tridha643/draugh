// why: the Board and the Card's page each keep their own idea of what is being inspected, and their messages cross. Each queue keeps its order, as postMessage does. The Board sends an order only when it differs from the last one. A new revision loads a page that holds no element, and the old page can still send a pick until then. A touch screen leaves the keyboard in a note while its owner presses other buttons, so nothing here waits for the note to close. Text edit is in web-text-edit. Not checked: other Cards, forged messages, and the outline after a button press and a click in the page cross on the way.
type Element = "a" | "b";
type Tool = "inspect" | "comment";
type Order = { on: boolean; keep: boolean };
type Pick = { element: Element; from: Element | null } | "cancel";
type Measured = { from: Element; to: Element; isOld: boolean };

let inspecting = false;
let tool: Tool = "inspect";
let shown: Element | null = null;
let measured: Measured | null = null;
let isOld = false;
let noted: { element: Element | null; isOld: boolean } | null = null;
let stopped = true;

let writing: Element | null = null;
let isFresh = false;

let pageInspecting = false;
let held: Element | null = null;
let loading = false;
let crossed = false;

let told: Order = { on: false, keep: false };
let orders: Order[] = [];
let picks: Pick[] = [];

const keepsOutline = () => shown !== null || isFresh;

const tellPage = () => {
  const order = { on: inspecting, keep: keepsOutline() };
  if (order.on === told.on && order.keep === told.keep) return;
  told = order;
  orders = [...orders, order];
};

const hasRoom = () => orders.length + picks.length < 2;

const startPick = (next: Tool) => {
  crossed = picks.length > 0;
  stopped = false;
  inspecting = true;
  tool = next;
  shown = null;
  measured = null;
  isFresh = false;
  tellPage();
};

const stopPick = () => {
  if (picks.length > 0) crossed = true;
  inspecting = false;
  tellPage();
};

const press = (next: Tool) => {
  if (!hasRoom()) return;
  if (inspecting && tool === next) stopPick();
  else startPick(next);
};

export const personPressesInspect = () => press("inspect");
export const personPressesComment = () => press("comment");

export const personPicksAgain = () => {
  if (hasRoom() && shown !== null && isOld) startPick("inspect");
};

export const personMeasures = () => {
  // skip check: this cap only keeps the queues short enough to check.
  if (!hasRoom()) return;
  if (shown === null || isOld) return;
  inspecting = true;
  tool = "inspect";
  tellPage();
};

export const personCancels = () => {
  if (hasRoom() && inspecting) stopPick();
};

export const personCloses = () => {
  // skip check: this cap only keeps the queues short enough to check.
  if (!hasRoom()) return;
  // skip check: closing nothing is harmless, and the Close button only shows with the Inspector.
  if (shown === null) return;
  stopped = true;
  shown = null;
  measured = null;
  stopPick();
};

const openNote = (element: Element, isOldElement: boolean) => {
  noted = { element, isOld: isOldElement };
  writing = element;
  isFresh = true;
};

export const personAddsNote = () => {
  // skip check: this cap only keeps the queues short enough to check.
  if (!hasRoom()) return;
  if (shown === null || isOld) return;
  openNote(shown, isOld);
  stopped = true;
  shown = null;
  measured = null;
  stopPick();
};

const reopenNote = (element: Element) => {
  // skip check: this cap only keeps the queues short enough to check.
  if (!hasRoom()) return;
  writing = element;
  isFresh = false;
  tellPage();
};
export const personReopensNoteOnA = () => reopenNote("a");
export const personReopensNoteOnB = () => reopenNote("b");

export const personFinishesNote = () => {
  // skip check: this cap only keeps the queues short enough to check.
  if (!hasRoom()) return;
  writing = null;
  isFresh = false;
  tellPage();
};

export const pageHearsOrder = () => {
  const order = orders[0];
  if (order === undefined) return;
  orders = orders.slice(1);
  if (!order.keep) held = null;
  pageInspecting = order.on;
};

const click = (element: Element) => {
  if (pageInspecting) {
    if (held === element) return;
    pageInspecting = false;
    if (orders.length > 0) crossed = true;
    picks = [...picks, { element, from: held }];
    if (held === null) held = element;
  }
};
export const personClicksA = () => click("a");
export const personClicksB = () => click("b");

export const personEscapesInThePage = () => {
  if (pageInspecting) {
    pageInspecting = false;
    picks = [...picks, "cancel"];
  }
};

export const cardIsResized = () => {
  isOld = true;
};

export const cardIsRevised = () => {
  isOld = true;
  loading = true;
};

export const revisedPageLoads = () => {
  if (!loading || picks.length > 0) return;
  loading = false;
  held = null;
  pageInspecting = false;
  orders = inspecting ? [{ on: true, keep: keepsOutline() }] : [];
};

export const boardHearsPick = () => {
  const pick = picks[0];
  if (pick === undefined) return;
  picks = picks.slice(1);
  if (!inspecting) return;
  if (pick === "cancel") {
    inspecting = false;
  } else if (tool === "comment") {
    if (!loading) openNote(pick.element, loading);
    inspecting = false;
  } else if (pick.from === null) {
    shown = pick.element;
    measured = null;
    isOld = loading;
    inspecting = false;
  } else if (pick.from === shown) {
    if (!isOld) measured = { from: pick.from, to: pick.element, isOld };
    inspecting = false;
  } else {
    shown = null;
    measured = null;
  }
  tellPage();
};

const isSettled = () => !loading && orders.length === 0 && picks.length === 0;

export const distanceStartsAtTheShownElement = () => measured === null || measured.from === shown;
export const distanceEndsAtAnotherElement = () => measured === null || measured.to !== shown;
export const distanceNeverJoinsOldNumbers = () => measured === null || !measured.isOld;
export const noteNamesAnElement = () => noted === null || noted.element !== null;
export const noteNeverUsesOldNumbers = () => noted === null || !noted.isOld;
export const nothingOpensAfterClosing = () => !stopped || shown === null;
export const commentNeverOpensTheInspector = () => tool === "inspect" || shown === null;
export const outlineNamesWhatThePersonSees = () => !isSettled() || crossed || held === null || held === (shown ?? writing);
export const pageListensWheneverTheBoardWaits = () => !isSettled() || pageInspecting === inspecting;
