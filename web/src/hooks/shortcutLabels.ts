import { isApplePlatform, keyLabel } from "../engine/shortcuts";

export const MOD_KEY = isApplePlatform(navigator.platform) ? "⌘" : "Ctrl";
export const shortcutLabel = (mac: string): string => keyLabel(mac, MOD_KEY === "⌘");
