import { useLayoutEffect, useRef, useState, type ReactElement, type Ref } from "react";
import type { Mark, MarkReply } from "../types";
import { relativeAge } from "../engine/workspace";

const LONG_REPLY_PX = 216;

interface ReplyProps {
  readonly reply: MarkReply;
  readonly noteStatus: Mark["status"];
}

function ReplyHeading({ reply, noteStatus }: ReplyProps): ReactElement {
  return (
    <span className="mark-note__reply-by">
      {reply.instance}
      {reply.status && reply.status !== noteStatus && <span className="mark-note__reply-meta">{reply.status}</span>}
      {reply.at && (
        <time className="mark-note__reply-meta" dateTime={reply.at} title={new Date(reply.at).toLocaleString()}>
          {relativeAge(reply.at, Date.now())}
        </time>
      )}
    </span>
  );
}

function ReplyBody({
  text,
  isClamped = false,
  ref,
}: {
  readonly text: string;
  readonly isClamped?: boolean;
  readonly ref?: Ref<HTMLDivElement>;
}): ReactElement {
  return (
    <div ref={ref} className="mark-note__reply-body" data-clamped={isClamped || undefined}>
      {text.split(/\n{2,}/).map((paragraph, i) => (
        <p key={i}>{paragraph}</p>
      ))}
    </div>
  );
}

function LatestReply({ reply, noteStatus }: ReplyProps): ReactElement {
  const [isOpen, setIsOpen] = useState(false);
  const [isLong, setIsLong] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  // why: a resize changes how tall the text is, so every render measures it again.
  useLayoutEffect(() => {
    if (bodyRef.current) setIsLong(bodyRef.current.scrollHeight > LONG_REPLY_PX);
  });
  return (
    <div className="mark-note__reply">
      <ReplyHeading reply={reply} noteStatus={noteStatus} />
      <ReplyBody ref={bodyRef} text={reply.body} isClamped={isLong && !isOpen} />
      {isLong && (
        <button type="button" className="mark-note__more" aria-expanded={isOpen} onClick={() => setIsOpen(!isOpen)}>
          {isOpen ? "Show less" : "Show more"}
        </button>
      )}
    </div>
  );
}

export function MarkNoteReplies({
  label,
  status,
  replies,
}: {
  readonly label: string;
  readonly status: Mark["status"];
  readonly replies: NonNullable<Mark["replies"]>;
}): ReactElement {
  const latest = replies.at(-1);
  return (
    <div className="mark-note__thread" role="log" aria-label={`${label} replies`}>
      {replies.slice(0, -1).map((reply, i) => (
        <details key={`${reply.at ?? ""}:${i}`} className="mark-note__reply">
          <summary>
            <ReplyHeading reply={reply} noteStatus={status} />
          </summary>
          <ReplyBody text={reply.body} />
        </details>
      ))}
      {latest && <LatestReply key={`${latest.at ?? ""}:${replies.length}`} reply={latest} noteStatus={status} />}
    </div>
  );
}
