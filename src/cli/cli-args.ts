import { BadRequestError } from "../ports/errors.ts";

export interface ParsedCli {
  readonly values: ReadonlyMap<string, string>;
  readonly booleans: ReadonlySet<string>;
  readonly pos: ReadonlyArray<string>;
}

const BOOLEAN_FLAGS: ReadonlySet<string> = new Set([
  "compact",
  "json",
  "marks",
  "open",
  "raw",
  "tern",
  "threads",
  "hook",
  "user",
  "shared",
  "dry-run",
]);
const SHORT_FLAGS: ReadonlyMap<string, string> = new Map([["-m", "message"]]);

const flagKey = (tok: string): string | null =>
  SHORT_FLAGS.get(tok) ?? (tok.startsWith("--") && tok.length > 2 ? tok.slice(2) : null);

export const parseCliArgs = (argv: ReadonlyArray<string>): ParsedCli => {
  const values = new Map<string, string>();
  const booleans = new Set<string>();
  const pos: Array<string> = [];
  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i] ?? "";
    const key = flagKey(tok);
    if (key === null) {
      if (tok !== "--") pos.push(tok);
    } else if (BOOLEAN_FLAGS.has(key)) {
      booleans.add(key);
    } else {
      i += 1;
      values.set(key, argv[i] ?? "");
    }
  }
  return { values, booleans, pos };
};

export const numFlag = (cli: ParsedCli, key: string): number | undefined => {
  const raw = cli.values.get(key);
  const n = raw === undefined ? Number.NaN : Number(raw);
  return Number.isInteger(n) ? n : undefined;
};

export const optionalField = <V>(key: string, value: V | undefined): Record<string, V> =>
  value === undefined ? {} : { [key]: value };

export const usageError = (message: string): BadRequestError => new BadRequestError({ message, issues: [] });
