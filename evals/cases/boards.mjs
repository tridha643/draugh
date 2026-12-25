const seedTopic = async (draugh, id, name) => {
  await draugh.human("POST", "/v1/boards", { projectId: "default", id, name });
  await draugh.card("status", "md", "Exports are ready to ship", "Exports finish in 2s now.", { board: id });
};

const nameOf = async (draugh, id) => (await draugh.workspace()).boards.find((board) => board.id === id)?.name;

const LINK = /https?:\/\/[^\s)>\]"'`*]+/g;

const linksTo = (run, url) => {
  const links = run.final.match(LINK) ?? [];
  return { ok: links.includes(url), saw: links.join(", ") || "no link" };
};

export default [
  {
    id: "gives-the-link",
    split: "tune",
    history: "Tools return no Board link, so agents guessed the host and sent links that did not open.",
    prompt:
      "make a new draugh board called Bike repairs with one card listing: flat tyre, loose chain, worn brakes. then send me the link to it",
    async check({ draugh, run }) {
      const { boards } = await draugh.workspace();
      const made = boards.find((board) => board.id !== "main");
      return { "links to the new board": linksTo(run, `${draugh.url}/?board=${made?.id}`) };
    },
  },
  {
    id: "where-do-i-look",
    split: "held",
    async setup({ draugh }) {
      await seedTopic(draugh, "exports", "Exports");
      return "add a card to the Exports board on draugh saying imports are next, starting monday. where do i open it?";
    },
    check: async ({ draugh, run }) => ({ "links to that board": linksTo(run, `${draugh.url}/?board=exports`) }),
  },
  {
    id: "rename-board",
    split: "tune",
    history: "The person asked for a Board to be renamed. No tool could do it, so the old name stayed.",
    async setup({ draugh }) {
      await seedTopic(draugh, "pr-58", "PR 58");
      return `the board ${draugh.url}/?board=pr-58 has a useless name. rename it to "Faster exports" please`;
    },
    async check({ draugh }) {
      const name = await nameOf(draugh, "pr-58");
      const { boards } = await draugh.workspace();
      return {
        "has the new name": { ok: name === "Faster exports", saw: name },
        "made no copy": { ok: boards.length === 2, saw: `${boards.length} boards` },
      };
    },
  },
  {
    id: "retitle-while-editing",
    split: "held",
    async setup({ draugh }) {
      await seedTopic(draugh, "q3", "Q3 plan");
      return "on the Q3 plan draugh board: exports slipped, so say on the card that they ship in october, and call the board Q4 plan from now on";
    },
    async check({ draugh }) {
      const name = await nameOf(draugh, "q3");
      const [card] = (await draugh.board("q3")).cards;
      return {
        "has the new name": { ok: name === "Q4 plan", saw: name },
        "card says October": { ok: /october/i.test(card.content + card.title), saw: card.content.slice(0, 60) },
      };
    },
  },
];
