import { useCallback, useSyncExternalStore } from "react";
import { PHONE_TOOLS_QUERY } from "../engine/chrome";

const phoneQuery = (): MediaQueryList | null => (typeof matchMedia === "function" ? matchMedia(PHONE_TOOLS_QUERY) : null);

export function useIsPhone(): boolean {
  const subscribe = useCallback((listener: () => void) => {
    const query = phoneQuery();
    query?.addEventListener?.("change", listener);
    return () => query?.removeEventListener?.("change", listener);
  }, []);
  return useSyncExternalStore(subscribe, () => phoneQuery()?.matches === true, () => false);
}
