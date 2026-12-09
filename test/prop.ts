/**
 * Tiny seeded property runner: a mulberry32 PRNG, shrinkable arbitraries, and `forAll`, which
 * shrinks a failing case to a minimal counterexample and report it with the seed that replays it.
 */

export interface Rng {
  /** Uniform float in `[0, 1)`. */
  readonly next: () => number;
  /** Uniform integer in `[lo, hi]`. */
  readonly int: (lo: number, hi: number) => number;
}

/** mulberry32: fast, 32-bit state, identical sequences for identical seeds. */
const makeRng = (seed: number): Rng => {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  return { next, int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)) };
};

/** A generator plus a shrinker that yields strictly simpler candidates first. */
export interface Arb<T> {
  readonly gen: (rng: Rng) => T;
  readonly shrink: (value: T) => Iterable<T>;
}

const noShrink = function* <T>(_value: T): Iterable<T> {};

export const arb = <T>(gen: (rng: Rng) => T, shrink: (value: T) => Iterable<T> = noShrink): Arb<T> => ({
  gen,
  shrink,
});

/** Integers in `[lo, hi]`, shrinking toward `lo`. */
export const int = (lo: number, hi: number): Arb<number> =>
  arb(
    (rng) => rng.int(lo, hi),
    function* (n) {
      if (n > lo) yield lo;
      if (n - 1 > lo) yield Math.floor((n + lo) / 2);
      if (n - 1 >= lo) yield n - 1;
    },
  );

/** One of `options`, shrinking toward earlier entries. */
export const oneOf = <T>(options: ReadonlyArray<T>): Arb<T> =>
  arb(
    (rng) => options[rng.int(0, options.length - 1)] as T,
    function* (value) {
      const at = options.indexOf(value);
      for (let i = 0; i < at; i += 1) yield options[i] as T;
    },
  );

/** Arrays of `item` with `0..maxLength` entries, shrinking by dropping halves, single entries, then shrinking entries. */
export const array = <T>(item: Arb<T>, maxLength: number): Arb<ReadonlyArray<T>> =>
  arb<ReadonlyArray<T>>(
    (rng) => Array.from({ length: rng.int(0, maxLength) }, () => item.gen(rng)),
    function* (xs) {
      for (let size = Math.floor(xs.length / 2); size >= 1; size = Math.floor(size / 2)) {
        for (let start = 0; start + size <= xs.length; start += size) {
          yield [...xs.slice(0, start), ...xs.slice(start + size)];
        }
      }
      for (let i = 0; i < xs.length; i += 1) {
        for (const smaller of item.shrink(xs[i] as T)) yield xs.with(i, smaller);
      }
    },
  );

/** Pairs, shrinking the left side, then the right. */
export const pair = <A, B>(left: Arb<A>, right: Arb<B>): Arb<readonly [A, B]> =>
  arb(
    (rng) => [left.gen(rng), right.gen(rng)] as const,
    function* ([a, b]) {
      for (const smaller of left.shrink(a)) yield [smaller, b] as const;
      for (const smaller of right.shrink(b)) yield [a, smaller] as const;
    },
  );

export interface CheckOptions {
  readonly runs?: number;
  readonly seed?: number;
}

const DEFAULT_RUNS = 150;
const DEFAULT_SEED = 0xd4a6_6801;
const MAX_SHRINK_STEPS = 500;

type Outcome = { readonly ok: true } | { readonly ok: false; readonly error: unknown };

const failure = (name: string, seed: number, run: number, value: unknown, error: unknown): Error =>
  new Error(
    `property "${name}" failed (seed ${seed}, run ${run}); minimal counterexample:\n${JSON.stringify(value, null, 2)}\n${
      error instanceof Error ? error.message : String(error)
    }`,
    { cause: error },
  );

const attempt = async <T>(prop: (value: T) => unknown, value: T): Promise<Outcome> => {
  try {
    return (await prop(value)) === false ? { ok: false, error: new Error("property returned false") } : { ok: true };
  } catch (error) {
    return { ok: false, error };
  }
};

/** Greedy shrink: keep taking the first simpler candidate that still fails. */
const shrink = async <T>(a: Arb<T>, prop: (value: T) => unknown, value: T, error: unknown) => {
  let best = { value, error };
  for (let steps = 0; steps < MAX_SHRINK_STEPS; steps += 1) {
    let improved = false;
    for (const candidate of a.shrink(best.value)) {
      const outcome = await attempt(prop, candidate);
      if (!outcome.ok) {
        best = { value: candidate, error: outcome.error };
        improved = true;
        break;
      }
    }
    if (!improved) break;
  }
  return best;
};

/** Runs `prop` on `runs` seeded cases; rejects with the shrunk counterexample on the first failure. */
export const forAll = async <T>(
  name: string,
  a: Arb<T>,
  prop: (value: T) => unknown,
  opts: CheckOptions = {},
): Promise<void> => {
  const seed = opts.seed ?? DEFAULT_SEED;
  const rng = makeRng(seed);
  for (let run = 0; run < (opts.runs ?? DEFAULT_RUNS); run += 1) {
    const value = a.gen(rng);
    const outcome = await attempt(prop, value);
    if (!outcome.ok) {
      const best = await shrink(a, prop, value, outcome.error);
      throw failure(name, seed, run, best.value, best.error);
    }
  }
};
