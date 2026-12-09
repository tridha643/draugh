/** A JSON object off the wire or a `postMessage`, before its fields are checked. */
export type Loose = Record<string, unknown>;

export const isObj = (v: unknown): v is Loose => typeof v === "object" && v !== null;
