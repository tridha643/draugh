import { useEffect, useRef, useState } from "react";
import { connectionNotice, type ConnectionNotice } from "../engine/chrome";
import type { UseBoardChromeOptions } from "./boardChromeOptions";

const CONNECTION_GRACE_MS = 600;

export function useConnectionNotice(options: UseBoardChromeOptions): ConnectionNotice | null {
  const { state, toasts } = options;
  const link = connectionNotice(state.status, state.pendingWrites);
  const [linkShown, setLinkShown] = useState(false);
  const linkShownRef = useRef(false);
  const linkDown = link !== null;
  useEffect(() => {
    if (!linkDown) {
      if (linkShownRef.current) toasts.show({ text: "Back online", key: "connection" });
      linkShownRef.current = false;
      setLinkShown(false);
      return;
    }
    const timer = setTimeout(() => {
      linkShownRef.current = true;
      setLinkShown(true);
    }, CONNECTION_GRACE_MS);
    return () => clearTimeout(timer);
  }, [linkDown, toasts]);
  return linkShown ? link : null;
}
