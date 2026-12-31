import { memo } from "react";
import { createHtmlRenderer } from "@pierre/words/html";
import DOMPurify from "dompurify";
import { SAFE_ASSET_PATH_RE } from "../engine/safeLinks";
import { renderMermaidSvg } from "../engine/peleMermaid";

function preview(text: string) {
  const renderer = createHtmlRenderer({
    controls: false,
    lineNumbers: false,
    math: true,
    allowedHtml: {},
    urlTransform: (url, key) => key === "src" && (SAFE_ASSET_PATH_RE.test(url) || /^https:\/\//i.test(url)) ? url : null,
    plugins: { mermaid: { render: ({ code }) => renderMermaidSvg(code) } },
  });
  try {
    return DOMPurify.sanitize(renderer.render(text, false).html, {
      FORBID_TAGS: ["style", "foreignObject"],
      FORBID_ATTR: ["href", "xlink:href", "id", "name", "style"],
    });
  } finally {
    renderer.dispose();
  }
}

export const MarkdownPreview = memo(function MarkdownPreview({ text, index, onEdit }: {
  text: string; index: number; onEdit: (index: number) => void;
}) {
  const html = preview(text);
  return (
    <button className="md-preview" aria-label={`Edit block ${index + 1}`} onClick={() => onEdit(index)}>
      {html.trim() ? <div inert dangerouslySetInnerHTML={{ __html: html }} /> : text || "Write Markdown…"}
    </button>
  );
});
