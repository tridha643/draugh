import { memo, type ReactElement } from "react";
import { isSafeMediaUrl } from "../engine/safeLinks";
import { parseMarkdown, type Block, type Inline } from "../engine/markdown";

function InlineText({ inline }: { readonly inline: readonly Inline[] }): ReactElement {
  return (
    <>
      {inline.map((part, i) => {
        if (part.kind === "strong") return <strong key={i}>{part.text}</strong>;
        if (part.kind === "em") return <em key={i}>{part.text}</em>;
        if (part.kind === "code") return <code key={i}>{part.text}</code>;
        if (part.kind === "link")
          return (
            <a key={i} href={part.href} target="_blank" rel="noopener noreferrer">
              {part.text}
            </a>
          );
        return <span key={i}>{part.text}</span>;
      })}
    </>
  );
}

const HEADING_TAGS = { 1: "h2", 2: "h3", 3: "h4" } as const;

function MarkdownBlock({ block }: { readonly block: Block }): ReactElement {
  switch (block.kind) {
    case "heading": {
      const H = HEADING_TAGS[block.level];
      return (
        <H className="x-md__heading">
          <InlineText inline={block.inline} />
        </H>
      );
    }
    case "quote":
      return (
        <blockquote className="x-md__quote">
          <InlineText inline={block.inline} />
        </blockquote>
      );
    case "list": {
      const L = block.ordered ? "ol" : "ul";
      return (
        <L className="x-md__list">
          {block.items.map((item, i) => (
            <li key={i}>
              <InlineText inline={item} />
            </li>
          ))}
        </L>
      );
    }
    case "code":
      return <pre className="x-md__code">{block.text}</pre>;
    case "image":
      return isSafeMediaUrl(block.src) ? (
        <img className="x-md__image" src={block.src} alt={block.alt} loading="lazy" draggable={false} referrerPolicy="no-referrer" />
      ) : (
        <span />
      );
    case "rule":
      return <hr className="x-md__rule" />;
    default:
      return (
        <p className="x-md__p">
          <InlineText inline={block.inline} />
        </p>
      );
  }
}

export const XArticleMarkdown = memo(function XArticleMarkdown({ markdown }: { readonly markdown: string }): ReactElement {
  const blocks = parseMarkdown(markdown);
  return (
    <div className="x-md">
      {blocks.map((b, i) => (
        <MarkdownBlock key={i} block={b} />
      ))}
    </div>
  );
});
