import { Option, Schema } from "effect";
import { BrowserLogEntry } from "../../domain/api.ts";

export const decodeBrowserLog = (input: unknown): BrowserLogEntry | null =>
  Option.getOrNull(Schema.decodeUnknownOption(BrowserLogEntry)(input));

export const writeBrowserLog = (entry: BrowserLogEntry, who: string, userAgent: string | null | undefined): void =>
  console.error(`browser ${JSON.stringify({ ...entry, who, userAgent })}`);
