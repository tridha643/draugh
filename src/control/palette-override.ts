import type { BoardSummary, Palette } from "../domain/board.ts";

export const makePaletteOverride = <S extends BoardSummary>() => {
  const cache = new WeakMap<S, { readonly palette: Palette; readonly state: S }>();
  return (state: S, palette: Palette | undefined): S => {
    if (palette === undefined || state.palette === palette) return state;
    const cached = cache.get(state);
    if (cached?.palette === palette) return cached.state;
    const next: S = { ...state, palette };
    cache.set(state, { palette, state: next });
    return next;
  };
};
