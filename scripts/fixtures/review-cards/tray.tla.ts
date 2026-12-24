// Two tabs share one tray of marks. Not checked: `cover` notes & <b>drafts</b>.
let tray = { left: 0, right: 0 };
let sent = 0;
let note = "";
/** @fair */
export const pick = (tab: "left" | "right") => {
  if (tray[tab] > 0) return;
  tray = { ...tray, [tab]: 1 };
};
export const send = (tab: "left" | "right") => {
  if (tray[tab] !== 1 || sent > 2) return;
  sent += 1;
  tray = { ...tray, [tab]: 2 };
};
export const jot = () => {
  note = "a <i>";
};
export const sentOnce = () => sent < 2 && note.length < 9;
export const trayFits = () => tray.left <= 2;
