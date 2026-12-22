import type { ReactElement } from "react";
import type { Mark } from "../types";

export function MarkNoteReplies({ label, replies }: { readonly label: string; readonly replies: NonNullable<Mark["replies"]> }): ReactElement {
  return (
    <div className="mark-note__thread" role="log" aria-label={`${label} replies`}>
      {replies.map((reply, i) => (
        <div key={`${reply.at ?? ""}:${i}`} className="mark-note__reply">
          <span className="mark-note__reply-by">
            {reply.instance}
            {reply.status && <span className="mark-note__reply-status"> · {reply.status}</span>}
          </span>
          <p className="mark-note__reply-body">{reply.body}</p>
        </div>
      ))}
    </div>
  );
}
