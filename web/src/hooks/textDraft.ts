import type { TextFontFamily } from "../../../src/domain/text-fonts";

export interface TextDraft {
  readonly key: string;
  readonly x: number;
  readonly y: number;
  readonly editId?: string;
  readonly text?: string;
  readonly size?: number;
  readonly fontFamily?: TextFontFamily;
}

export const TEXT_PX = 24;
