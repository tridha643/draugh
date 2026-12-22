export const PALETTE_TOKEN = "__PALETTE__";

export const withPalette = (srcdoc: string, palette: string): string => srcdoc.split(PALETTE_TOKEN).join(palette);
