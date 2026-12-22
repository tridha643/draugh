// why: a send picks its marks from a snapshot before `submitMarks` saves them, so it is two steps. Not checked: cover messages, explicit mark ids, resolving marks and delivery of the event.
type Tab = "left" | "right";
interface Marks {
  m1: boolean;
  m2: boolean;
}
const NONE: Marks = { m1: false, m2: false };

let marks: { m1: boolean; m2: boolean | null } = { m1: false, m2: null };
let picked: { left: Marks | null; right: Marks | null } = { left: null, right: null };
let receipts: { left: Marks | null; right: Marks | null } = { left: null, right: null };
let sends = { left: 0, right: 0 };
let handovers = { m1: 0, m2: 0 };

export const drawMark = () => {
  if (marks.m2 === null) marks = { ...marks, m2: false };
};

export const pickMarks = (tab: Tab) => {
  if (picked[tab] !== null || sends[tab] === 2) return;
  sends = { ...sends, [tab]: sends[tab] + 1 };
  picked = { ...picked, [tab]: { m1: marks.m1 === false, m2: marks.m2 === false } };
};

export const submitMarks = (tab: Tab) => {
  const pick = picked[tab];
  if (pick === null) return;
  picked = { ...picked, [tab]: null };
  const ids = { m1: pick.m1 && marks.m1 !== true, m2: pick.m2 && marks.m2 !== true };
  if (receipts[tab] !== null || (!ids.m1 && !ids.m2)) return;
  receipts = { ...receipts, [tab]: ids };
  marks = { m1: marks.m1 || ids.m1, m2: ids.m2 ? true : marks.m2 };
  handovers = { m1: handovers.m1 + (ids.m1 ? 1 : 0), m2: handovers.m2 + (ids.m2 ? 1 : 0) };
};

export const eachMarkIsHandedOverOnce = () => handovers.m1 <= 1 && handovers.m2 <= 1;

const given = (mark: "m1" | "m2") => ((receipts.left ?? NONE)[mark] ? 1 : 0) + ((receipts.right ?? NONE)[mark] ? 1 : 0);

export const receiptsMatchHandovers = () => given("m1") === handovers.m1 && given("m2") === handovers.m2;
