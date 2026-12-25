// why: the Board and the Card's page each keep their own idea of what is being inspected, and their messages cross. Each queue keeps its order, as postMessage does. A reload stands for a new revision, whose page holds no element. Not checked: other Cards and forged messages.
type Element = "a" | "b";
type Order = { on: boolean; keep: boolean };
type Pick = { element: Element; from: Element | null };

let inspecting = false;
let shown: Element | null = null;
let measured: Pick | null = null;
let stopped = true;

let pageInspecting = false;
let held: Element | null = null;

let orders: Order[] = [];
let picks: Pick[] = [];

const tellPage = () => {
  orders = [...orders, { on: inspecting, keep: shown !== null }];
};

const hasRoom = () => orders.length + picks.length < 2;

const ask = (on: boolean, keep: boolean) => {
  if (hasRoom()) {
    stopped = !on && !keep;
    inspecting = on;
    if (!keep) {
      shown = null;
      measured = null;
    }
    tellPage();
  }
};

export const personInspects = () => ask(true, false);
export const personMeasures = () => ask(true, true);
export const personCancels = () => ask(false, true);
export const personCloses = () => ask(false, false);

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
    picks = [...picks, { element, from: held }];
    if (held === null) held = element;
  }
};
export const personClicksA = () => click("a");
export const personClicksB = () => click("b");

export const pageReloads = () => {
  if (hasRoom()) {
    held = null;
    pageInspecting = false;
    orders = [{ on: inspecting, keep: shown !== null }];
  }
};

export const boardHearsPick = () => {
  const pick = picks[0];
  if (pick === undefined) return;
  picks = picks.slice(1);
  if (!inspecting) return;
  if (pick.from === null) {
    shown = pick.element;
    measured = null;
    inspecting = false;
  } else if (pick.from === shown) {
    measured = pick;
    inspecting = false;
  } else {
    shown = null;
    measured = null;
  }
  tellPage();
};

export const distanceStartsAtTheShownElement = () => measured === null || measured.from === shown;
export const distanceEndsAtAnotherElement = () => measured === null || measured.element !== shown;
export const nothingOpensAfterClosing = () => !stopped || shown === null;
export const pageListensWheneverTheBoardWaits = () => orders.length > 0 || picks.length > 0 || pageInspecting === inspecting;
