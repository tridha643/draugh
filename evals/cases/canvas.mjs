const boxOf = (s) =>
  s.kind === "text"
    ? {
        x: s.x,
        y: s.y - s.size,
        w: Math.max(...s.text.split("\n").map((line) => line.length)) * s.size * 0.5,
        h: s.size * 1.25 * s.text.split("\n").length,
      }
    : { x: Math.min(s.x1, s.x2), y: Math.min(s.y1, s.y2), w: Math.abs(s.x2 - s.x1), h: Math.abs(s.y2 - s.y1) };

// why: an arrow may touch the edge of what it points at.
const TOUCH = 6;

const pathOf = (s) => [[s.x1, s.y1], ...(s.waypoints ?? []).map((p) => [p.x, p.y]), [s.x2, s.y2]];

const inside = (v, start, size) => v > start + TOUCH && v < start + size - TOUCH;

/** True when a straight run enters the box. */
const crosses = ([ax, ay], [bx, by], { x, y, w, h }) =>
  Array.from({ length: 101 }, (_, i) => i / 100).some(
    (t) => inside(ax + (bx - ax) * t, x, w) && inside(ay + (by - ay) * t, y, h),
  );

const isArrow = (s) => s.kind === "arrow" || s.kind === "line";

/** Arrows that run through a box or text they are not attached to. Curved ones are skipped. */
const strikes = (ink) => {
  const solid = ink.filter((s) => !isArrow(s) && s.kind !== "stroke");
  return ink
    .filter((s) => isArrow(s) && !s.curve && s.routing !== "curved" && s.routing !== "elbow")
    .flatMap((arrow) => {
      const ends = [arrow.startBinding?.targetId, arrow.endBinding?.targetId];
      const path = pathOf(arrow);
      return solid
        .filter((s) => !ends.includes(s.id) && path.slice(1).some((point, i) => crosses(path[i], point, boxOf(s))))
        .map((s) => `${arrow.id} through ${s.id}`);
    });
};

const checkDrawing =
  (places) =>
  async ({ draugh, run }) => {
    const { boards } = await draugh.workspace();
    const all = await Promise.all(boards.map(({ id }) => draugh.board(id)));
    const { ink } = all.toSorted((a, b) => b.ink.length - a.ink.length)[0];
    const struck = strikes(ink);
    const arrows = ink.filter(isArrow).length;
    const text = JSON.stringify(ink).toLowerCase();
    const missing = places.filter((place) => !text.includes(place));
    const shots = run.calls.filter((call) => call.tool === "get_canvas_shot").length;
    return {
      "draws every place": { ok: missing.length === 0, saw: missing.join(", ") || "all" },
      "joins them with arrows": { ok: arrows >= places.length, saw: arrows },
      "no arrow runs through a label or box": { ok: struck.length === 0, saw: struck.join(", ") || "none" },
      // why: one look at the draft and one after a fix.
      "needs at most 2 screenshots": { ok: shots <= 2, saw: shots },
    };
  };

export default [
  {
    id: "arrows-miss-labels",
    split: "tune",
    history: "The agent saw arrows striking through their labels in its screenshot and spent rounds moving them.",
    prompt:
      "draw our order flow right on the draugh canvas so i can move things around: web and phone orders go into one queue, the picker takes from it, if stock is short it goes to a buyer and comes back into the queue when stock lands, otherwise packing then courier. returns come back from the courier to the picker. label the arrows.",
    check: checkDrawing(["queue", "picker", "buyer", "packing", "courier"]),
  },
  {
    id: "ticket-drawing",
    split: "guard",
    prompt:
      "sketch on the draugh canvas, as shapes i can edit, how a support ticket moves: it starts in triage, triage sends bugs to engineering and questions to the help desk. engineering sends a fix to testing, testing sends failures back to engineering, and passes go to the help desk who tell the customer. put words on the arrows.",
    check: checkDrawing(["triage", "engineering", "testing", "help desk"]),
  },
];
