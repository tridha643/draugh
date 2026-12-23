import type { MarkId } from "../domain/board-ids.ts";
import { markAuthorKind, type MarkRecord } from "../domain/mark-record.ts";
import { BadRequestError, NotFoundError } from "./errors.ts";

const isOpenHumanMark = (mark: MarkRecord): boolean => markAuthorKind(mark) === "human" && mark.status === "open";

export const isPendingReviewMark = (mark: MarkRecord): boolean =>
  isOpenHumanMark(mark) && (mark.submittedAt ?? null) === null;

export const resolveSubmittedMarks = (
  marks: ReadonlyArray<MarkRecord>,
  ids: ReadonlyArray<MarkId> | undefined,
): MarkRecord[] | BadRequestError | NotFoundError => {
  if (ids === undefined) return marks.filter(isPendingReviewMark).sort((a, b) => a.seq - b.seq);
  const byId = new Map(marks.map((mark) => [mark.id, mark]));
  const picked: MarkRecord[] = [];
  for (const id of new Set(ids)) {
    const mark = byId.get(id);
    if (mark === undefined) return new NotFoundError({ message: `Mark ${id} not found.` });
    if (!isOpenHumanMark(mark)) {
      return new BadRequestError({
        message: `Mark ${id} cannot be submitted; only open human marks can be sent to an agent.`,
        issues: [{ path: "markIds", message: `mark ${id} is not an open human mark` }],
      });
    }
    picked.push(mark);
  }
  return picked;
};
