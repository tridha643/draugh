import { boardMade } from "../checks.mjs";

const count = (run, tool) => run.calls.filter((call) => call.tool === tool).length;

const extent = ({ cards }) => {
  const right = Math.max(...cards.map((c) => c.frame.x + c.frame.w));
  const bottom = Math.max(...cards.map((c) => c.frame.y + c.frame.h));
  return { w: right - Math.min(...cards.map((c) => c.frame.x)), h: bottom - Math.min(...cards.map((c) => c.frame.y)) };
};

const overlapping = ({ cards }) =>
  cards.flatMap((a, i) =>
    cards
      .slice(i + 1)
      .filter(
        ({ frame: b }) =>
          a.frame.x < b.x + b.w && b.x < a.frame.x + a.frame.w && a.frame.y < b.y + b.h && b.y < a.frame.y + a.frame.h,
      ),
  ).length;

const zoomToFit = ({ w, h }) => Math.min(1440 / w, 900 / h, 1);

const layoutChecks = async ({ draugh, run }) => {
  const board = await boardMade(draugh);
  const zoom = zoomToFit(extent(board));
  return {
    "at least 5 cards": { ok: board.cards.length >= 5, saw: board.cards.length },
    // why: the agent rebuilt a Board that fit a laptop screen at 31% zoom. The person kept the one that fit at 64%.
    "fits a laptop screen at half size": { ok: zoom >= 0.5, saw: `${Math.round(zoom * 100)}%` },
    "no cards overlap": { ok: overlapping(board) === 0, saw: overlapping(board) },
    "moves at most 1 card by hand": { ok: count(run, "place_card") <= 1, saw: count(run, "place_card") },
  };
};

export default [
  {
    id: "five-children",
    split: "tune",
    history: "Five linked Cards landed in one column 2,900 units tall. The agent moved each by hand, twice.",
    prompt: `new draugh board for our bakery launch. one overview card, and linked to it one card each for: ovens, staff rota, suppliers, opening day, budget. each card gets a small diagram and one line of text. facts: two ovens, bread at 5am, pastries at 6am. four staff in two shifts. flour comes monday, dairy daily. opening day is saturday 8am with free coffee until 10. budget is 40k: 22k ovens, 9k fit-out, 6k stock, 3k spare.`,
    check: layoutChecks,
  },
  {
    id: "six-children",
    split: "held",
    prompt: `put our school trip on a new draugh board: a main card with the plan, then a card hanging off it for each of coach, lunch, groups, museum route, safety, costs. a little drawing in each. facts: coach leaves 8:15, back by 16:00. packed lunch at 12:30 in the courtyard. 48 pupils in 6 groups, one adult each. route goes fossils, planets, engines, shop. each adult has the register and a phone, meet at the main stairs if lost. 12 per pupil: 7 coach, 5 entry.`,
    check: layoutChecks,
  },
  {
    id: "move-and-resize",
    split: "guard",
    history: "place_card takes flat fields where write_card takes a frame, so the first move failed.",
    async setup({ draugh }) {
      await draugh.card("plan", "md", "Plan", "Paint the hall first.", { frame: { x: 0, y: 0, w: 560, h: 320 } });
      await draugh.card("costs", "md", "Costs", "Paint is 300.", { frame: { x: 0, y: 2000, w: 560, h: 320 } });
      await draugh.card("dates", "md", "Dates", "Start on 4 May.", { frame: { x: 0, y: 4000, w: 560, h: 320 } });
      return "on my draugh board put the three cards side by side in a row, plan then costs then dates, each 480 wide";
    },
    async check({ draugh, run }) {
      const { cards } = await draugh.board();
      const [plan, costs, dates] = ["plan", "costs", "dates"].map((id) => cards.find((card) => card.id === id).frame);
      const failed = run.calls.filter((call) => call.isError);
      return {
        "in a row": {
          ok: plan.x < costs.x && costs.x < dates.x && Math.abs(plan.y - dates.y) < 40,
          saw: [plan.x, costs.x, dates.x].join(", "),
        },
        "each 480 wide": {
          ok: [plan, costs, dates].every((frame) => frame.w === 480),
          saw: [plan.w, costs.w, dates.w].join(", "),
        },
        "no failed calls": {
          ok: failed.length === 0,
          saw: failed.map((call) => `${call.tool}: ${call.output.slice(0, 80)}`).join("; ") || "none",
        },
      };
    },
  },
];
