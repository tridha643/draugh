type Items = readonly { readonly id: string }[];

export function savedCanvas<C extends { ink: Items; frames: Items }>(canvas: C, body: Record<string, Items & readonly string[]>): Pick<C, "ink" | "frames"> {
  const change = (items: Items, upserts: Items = [], deletes: readonly string[] = []): Items => {
    const sent = new Map(upserts.map((item) => [item.id, item]));
    const kept = items.filter((item) => !deletes.includes(item.id)).map((item) => sent.get(item.id) ?? item);
    const all = [...kept, ...upserts.filter((item) => !items.some((known) => known.id === item.id))];
    return body.order ? all.toSorted((a, b) => body.order!.indexOf(a.id) - body.order!.indexOf(b.id)) : all;
  };
  return {
    ink: body.ink ?? change(canvas.ink, body.upsertShapes, body.deleteShapeIds),
    frames: body.frames ?? change(canvas.frames, body.upsertFrames, body.deleteFrameIds),
  } as Pick<C, "ink" | "frames">;
}
