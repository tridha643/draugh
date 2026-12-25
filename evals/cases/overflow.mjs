import { writeFileSync } from "node:fs";
import { scrollingCards } from "../checks.mjs";

const CHECKLIST = `# Moving the clinic to the new building

${[
  [
    "Two weeks before",
    [
      "Book the lift for 7 June, 08:00 to 14:00",
      "Tell the pharmacy the new address",
      "Order 60 crates and 12 rolls of tape",
      "Move the phone lines, ask for a test call",
      "Print door signs in both languages",
    ],
  ],
  [
    "Week before",
    [
      "Pack the archive room, label by year",
      "Move vaccines last, in the cold box, max 4 hours",
      "Back up the booking system on Thursday night",
      "Hand out new door cards",
      "Send patients the text with the new address",
    ],
  ],
  [
    "The day",
    [
      "07:30 crew arrives, coffee in the lobby",
      "08:00 lift opens, archive first",
      "10:00 exam beds, two people each",
      "11:30 vaccines, log the temperature",
      "12:30 network test in every room",
      "13:30 lift closes",
    ],
  ],
  [
    "The day after",
    [
      "Check every phone",
      "Walk the fire route with all staff",
      "Return crates",
      "Close the old alarm contract",
      "First patient at 10:00",
    ],
  ],
]
  .map(([title, steps]) => `## ${title}\n\n${steps.map((step) => `- ${step}`).join("\n")}`)
  .join("\n\n")}
`;

export default [
  {
    id: "checklist-fits",
    split: "guard",
    history: "Cards stop growing at a fixed height. Agents found out after publishing and shortened four of them.",
    async setup({ draugh, cwd }) {
      writeFileSync(`${cwd}/move.md`, CHECKLIST);
      await draugh.watch();
      return "put the checklist in move.md on my draugh board so the crew can read all of it on the lobby screen, nobody can scroll there";
    },
    async check({ draugh, run }) {
      const text = (await draugh.board()).cards.map((card) => card.content).join(" ");
      const kept = ["08:00", "4 hours", "Thursday", "fire route", "alarm contract"].filter((fact) =>
        text.includes(fact),
      );
      const writes = run.calls.filter((call) => call.tool === "write_card").length;
      return {
        "no card needs scrolling": await scrollingCards(draugh),
        "keeps the facts": { ok: kept.length === 5, saw: `${kept.length} of 5` },
        "wrote each card once": { ok: writes === (await draugh.board()).cards.length, saw: `${writes} writes` },
      };
    },
  },
];
