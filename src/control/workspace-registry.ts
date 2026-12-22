import { Effect } from "effect";
import { BadRequestError, ConflictError, NotFoundError } from "../ports/errors.ts";

const recordNotFound = (what: string) =>
  new NotFoundError({ message: `${what} not found. Call list_projects for valid ids.` });
export const editConflict = (what: string) =>
  new ConflictError({ message: `${what} already exists`, currentBaseVersion: null });
export const invalidEdit = (message: string) => new BadRequestError({ message, issues: [] });

export const findIn = <A extends { readonly id: string }>(items: ReadonlyArray<A>, id: string, what: string) => {
  const found = items.find((item) => item.id === id);
  return found === undefined ? Effect.fail(recordNotFound(what)) : Effect.succeed(found);
};

export const replaceIn = <A extends { readonly id: string }>(items: ReadonlyArray<A>, next: A): ReadonlyArray<A> =>
  items.map((item) => (item.id === next.id ? next : item));

export const idsOf = (items: ReadonlyArray<{ readonly id: string }>): ReadonlySet<string> =>
  new Set(items.map((item) => item.id));
