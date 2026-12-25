const words = (text) => text.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;

const split = (content, drawing, noise) => ({
  prose: words(content.replace(drawing, " ").replace(noise, " ")),
  drawings: content.match(drawing)?.length ?? 0,
});

const ANATOMY = {
  md: (content) => split(content, /```mermaid[\s\S]*?```/g, /```[\s\S]*?```/g),
  html: (content) =>
    split(content.replace(/<(script|style)[\s\S]*?<\/\1>/g, " "), /<(svg|canvas)[\s\S]*?<\/\1>/g, /<[^>]+>/g),
  image: () => ({ prose: 0, drawings: 1 }),
};

/** Splits a Card into what is read as prose and how many pictures it draws. */
const anatomy = ({ kind, content }) => ANATOMY[kind]?.(content) ?? { prose: 0, drawings: 0 };

/** The Board an agent made for the request, or main if it stayed there. */
export async function boardMade(draugh) {
  const { boards } = await draugh.workspace();
  return draugh.board((boards.findLast((board) => board.id !== "main") ?? boards[0]).id);
}

/** Cards on a Board that a reader has to scroll. */
export async function scrollingCards(draugh, id = "main") {
  const page = await draugh.watch(id);
  const { cards } = await draugh.board(id);
  const found = [];
  for (const { id: cardId } of cards) {
    await draugh.human("POST", "/v1/viewport/focus", { cardId }, id);
    await page.waitForTimeout(1_500);
    if (await page.locator(`.card[data-card-id="${cardId}"] .card-overflow-fade`).count()) found.push(cardId);
  }
  return { ok: found.length === 0, saw: found.join(", ") || "none" };
}

export async function mapChecks({ draugh }) {
  const { id, cards, ink } = await boardMade(draugh);
  const parts = cards.map(anatomy);
  const drawn = parts.filter((part) => part.drawings > 0).length;
  const prose = Math.round(parts.reduce((sum, part) => sum + part.prose, 0) / Math.max(1, parts.length));
  return {
    "made something": { ok: cards.length + ink.length > 0, saw: `${cards.length} cards, ${ink.length} shapes` },
    "at most 45 words of prose a card": { ok: prose <= 45, saw: prose },
    "3 of 4 cards have a picture": { ok: drawn >= cards.length * 0.75, saw: `${drawn} of ${cards.length}` },
    "no card needs scrolling": await scrollingCards(draugh, id),
  };
}
