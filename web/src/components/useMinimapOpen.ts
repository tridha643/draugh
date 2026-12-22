import { useState } from "react";

const OPEN_KEY = "desk.minimap.open";
const WIDE_VIEWPORT_PX = 900;

function storedOpen(): boolean {
  try {
    const v = localStorage.getItem(OPEN_KEY);
    if (v !== null) return v === "1";
  } catch {}
  return typeof window !== "undefined" && window.innerWidth >= WIDE_VIEWPORT_PX;
}

export function useMinimapOpen() {
  const [open, setOpen] = useState(storedOpen);
  const toggle = (): void => {
    setOpen((v) => {
      try {
        localStorage.setItem(OPEN_KEY, v ? "0" : "1");
      } catch {}
      return !v;
    });
  };
  return { open, toggle };
}
