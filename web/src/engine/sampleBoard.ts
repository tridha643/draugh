import type { Board } from "../types";

export const EMPTY_BOARD: Board = { cards: [], frames: [], edges: [], marks: [], ink: [], seq: 0 };

export const loadSampleBoard = (): Promise<Board> =>
  import("./fallbackBoard").then(({ FALLBACK_BOARD }) => FALLBACK_BOARD, () => EMPTY_BOARD);
