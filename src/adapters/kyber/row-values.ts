import { Schema } from "effect";
import type { ISql } from "postgres";

const decodeText = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.String));

// why: Postgres accepts at most 65,535 bound parameters per statement.
export function* rowBatches<T>(rows: readonly T[]) {
  const size = 1000;
  for (let i = 0; i < rows.length; i += size) yield rows.slice(i, i + size);
}

// why: these keys may hold NUL, which Postgres text cannot store.
export const textKey = (value: string) => JSON.stringify(value).slice(1, -1);

export const fromTextKey = (key: string) => decodeText(`"${key}"`);

export const insertBatched = async (
  tx: ISql,
  table: string,
  rows: ReadonlyArray<Record<string, string | number | null>>,
) => {
  for (const chunk of rowBatches(rows)) {
    await tx`insert into ${tx(table)} ${tx(chunk)}`;
  }
};
