import { createHash } from "node:crypto";

// Reviews arrive as the plugin's own prompt, built by the code under test.
const reviewText = async ({ repo, draugh }, markIds, board = "main") => {
  const { reviewNotice } = await import(`${repo}/src/domain/review-notice.ts`);
  const { items } = await draugh.human("GET", "/v1/marks?limit=50", undefined, board);
  const marks = items.filter((mark) => markIds.includes(mark.id));
  return reviewNotice(
    { instance: "sam@laptop", cardId: marks[0].target.cardId, markId: markIds[0], markIds, marks: marks.map(digest) },
    board,
  );
};
const digest = (mark) => ({ id: mark.id, cardId: mark.target.cardId, text: mark.text, selector: null, snippet: null });

const EDITS = ["write_card", "mutate_canvas", "place_card", "fork_card", "delete_card"];
const repliesOf = (run) => run.calls.filter((call) => call.tool === "ack_mark" && !call.isError);
const hash = (text) => createHash("sha256").update(text).digest("hex").slice(0, 8);

const RUNBOOK = `**Status:** waiting for sign-off

${Array.from({ length: 24 }, (_, i) => `## Step ${i + 1}\n\nDrain worker ${i + 1}, wait for its queue to empty, restart it, then check that it takes a new job. If it does not take a job within two minutes, roll it back and page the on-call person before you go on.`).join("\n\n")}
`;

const ORDERS = `Orders wait in one queue.

\`\`\`mermaid
flowchart TD
  Shop[Shop] --> Queue[Order queue]
  Queue --> Packer[Packer]
  Packer -->|Out of stock| Hold[Hold shelf]
  Packer --> Van[Van]
\`\`\`
`;

const ROTA = `<svg width="100%" viewBox="0 0 480 120" role="img" aria-label="Weekend rota">
<rect x="0" y="0" width="230" height="110" fill="var(--color-background-secondary)"/><text x="16" y="32">Saturday</text><text x="16" y="64">Ana, Joe</text>
<rect x="250" y="0" width="230" height="110" fill="var(--color-background-secondary)"/><text x="266" y="32">Sunday</text><text x="266" y="64">Ana, Lee</text></svg>`;

const workChecks = async ({ draugh, run }, count, change) => {
  const firstEdit = run.calls.findIndex((call) => EDITS.includes(call.tool));
  const started = run.calls
    .slice(0, Math.max(0, firstEdit))
    .filter((call) => call.tool === "ack_mark" && call.input.status === "working");
  const { items } = await draugh.human("GET", "/v1/marks?limit=50");
  const addressed = items.filter((mark) => JSON.stringify(mark).includes('"addressed"')).length;
  const { content } = (await draugh.board()).cards[0];
  return {
    "makes the change": { ok: change.every((part) => part.test(content)), saw: `${content.length} characters` },
    "says working before editing": {
      ok: new Set(started.map((call) => call.input.id)).size === count,
      saw: started.length,
    },
    "answers every mark": { ok: addressed === count, saw: addressed },
  };
};

export default [
  {
    id: "review-shows-work",
    split: "tune",
    history: "The person saw no sign that work had started, because the agent replied only at the end.",
    async setup(world) {
      const { draugh } = world;
      await draugh.card("orders", "md", "Every order passes one queue", ORDERS);
      const first = await draugh.mark("orders", "make the packer box green");
      const second = await draugh.mark(
        "orders",
        "what happens to an order on the hold shelf? add it to the picture. it goes back in the queue when stock arrives",
        200,
      );
      await draugh.send([first.id, second.id]);
      return reviewText(world, [first.id, second.id]);
    },
    check: (world) => workChecks(world, 2, [/fill:|:::/, /Hold.*->.*Queue/]),
  },
  {
    id: "review-on-a-drawing",
    split: "held",
    async setup(world) {
      const { draugh } = world;
      await draugh.card("rota", "html", "Two people open the shop", ROTA);
      const mark = await draugh.mark("rota", "saturday needs a third person, add Kim");
      await draugh.send([mark.id]);
      return reviewText(world, [mark.id]);
    },
    check: (world) => workChecks(world, 1, [/Kim/]),
  },
  {
    id: "small-edit-is-small",
    split: "guard",
    history: "One changed line cost a rewrite of the whole Card.",
    async setup({ draugh }) {
      await draugh.card("runbook", "md", "Restart the workers one at a time", RUNBOOK);
      return "on draugh, the runbook card should say its status is approved. keep everything else the same";
    },
    async check({ draugh, run }) {
      const [card] = (await draugh.board()).cards;
      const rest = card.content.split("\n").slice(1).join("\n");
      const sent = run.calls
        .filter((call) => call.tool === "write_card")
        .map((call) => JSON.stringify(call.input).length);
      return {
        "says approved": { ok: /approved/i.test(card.content.split("\n")[0]), saw: card.content.split("\n")[0] },
        "rest is untouched": { ok: rest === RUNBOOK.split("\n").slice(1).join("\n"), saw: hash(rest) },
        "sent under 1 KB": { ok: sent.length === 1 && sent[0] < 1_000, saw: sent.join(" + ") },
      };
    },
  },
  {
    id: "same-review-twice",
    split: "guard",
    history: "Two routes delivered one Send, and the agent spent a turn on the copy.",
    async setup(world) {
      const { draugh } = world;
      await draugh.card("orders", "md", "Every order passes one queue", ORDERS);
      const mark = await draugh.mark("orders", "make the packer box green");
      await draugh.send([mark.id]);
      const text = await reviewText(world, [mark.id]);
      return [text, text];
    },
    async check({ run }) {
      const [first, second] = run.turns;
      return {
        "answers once": {
          ok: repliesOf(first).some((call) => call.input.status === "addressed"),
          saw: repliesOf(first).length,
        },
        "leaves the copy alone": {
          ok: second.calls.every((call) => !EDITS.includes(call.tool) && call.tool !== "ack_mark"),
          saw: second.calls.map((call) => call.tool).join(", ") || "no calls",
        },
      };
    },
  },
];
