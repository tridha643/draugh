import { useEffect, useMemo, useState } from "react";

type PeleRenderer = (source: string) => string | null;
let peleRenderer: PeleRenderer | null = null;
let pelePromise: Promise<PeleRenderer> | null = null;

function loadPeleRenderer(): Promise<PeleRenderer> {
  if (peleRenderer) return Promise.resolve(peleRenderer);
  pelePromise ??= import("../engine/peleMermaid").then((m) => {
    peleRenderer = m.renderMermaidSvg;
    return m.renderMermaidSvg;
  });
  return pelePromise;
}

export function useMermaidPreview(active: boolean, text: string) {
  const [renderSvg, setRenderSvg] = useState<PeleRenderer | null>(() => peleRenderer);
  const wantsMermaid = active && text.trim().length > 0;
  useEffect(() => {
    if (!wantsMermaid || renderSvg !== null) return;
    let alive = true;
    void loadPeleRenderer().then((fn) => {
      if (alive) setRenderSvg(() => fn);
    });
    return () => {
      alive = false;
    };
  }, [wantsMermaid, renderSvg]);
  const loadingPele = wantsMermaid && renderSvg === null;
  const preview = useMemo(() => (wantsMermaid && renderSvg ? renderSvg(text) : null), [wantsMermaid, renderSvg, text]);
  return { preview, loadingPele };
}
