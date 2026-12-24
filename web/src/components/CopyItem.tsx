import { useRef, useState } from "react";
import { writeClipboard } from "../engine/clipboard";
import { MorphIcon } from "../primitives/icons";

const CHECK_MS = 1400;

const focusOnMount = (el: HTMLElement | null) => el?.focus();

export function CopyItem({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState<boolean>();
  const item = useRef<HTMLButtonElement>(null);
  const reset = useRef<ReturnType<typeof setTimeout>>(undefined);
  const copy = async () => {
    const ok = await writeClipboard(text, item.current);
    clearTimeout(reset.current);
    setCopied(ok);
    if (!ok) return;
    reset.current = setTimeout(() => setCopied(undefined), CHECK_MS);
  };
  // why: text inside a button can't be selected in every browser, so a failed copy shows plain text instead.
  return (
    <>
      {copied === false ? (
        <pre ref={focusOnMount} tabIndex={-1}>
          {text}
        </pre>
      ) : (
        <button ref={item} type="button" className="copy-item" aria-label={`Copy ${label}: ${text}`} onClick={() => void copy()}>
          <span>{text}</span>
          <MorphIcon name={copied ? "check" : "copy"} names={["copy", "check"]} size={14} />
        </button>
      )}
      <p className={copied === false ? undefined : "visually-hidden"} role="status">
        {copied && `Copied ${label}`}
        {copied === false && "Couldn’t copy. Select the text above."}
      </p>
    </>
  );
}
