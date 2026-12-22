import { useEffect, useState } from "react";
import { cardRawUrl } from "../engine/server-sync/cardUrls";
import { parseXPostContent } from "../engine/server-sync/cardContent";
import type { Card, XPost } from "../types";

export function useXPost(card: Card): XPost | null | undefined {
  const url = cardRawUrl(card);
  const key = `${url}:${card.rev}`;
  const [loaded, setLoaded] = useState<{ key: string; post: XPost | null }>();
  useEffect(() => {
    if (card.x) return;
    const controller = new AbortController();
    const load = async () => {
      const res = await fetch(url, { signal: controller.signal });
      const detail = res.ok ? await res.json() : null;
      return detail?.content ? parseXPostContent(detail.content) : null;
    };
    void load().catch(() => null).then((post) => {
      if (!controller.signal.aborted) setLoaded({ key, post: post ?? null });
    });
    return () => controller.abort();
  }, [key, url, card.x]);
  return card.x ?? (loaded?.key === key ? loaded.post : undefined);
}
