export const MAX_PROMPT_CHARS = 4000;
export const PROMPT_MUTE_MS = 30_000;
const stripControlChars = (text: string): string => {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if ((code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f) continue;
    out += text[i];
  }
  return out;
};

export const cleanPrompt = (text: string): string => stripControlChars(text).trim().slice(0, MAX_PROMPT_CHARS);

export const promptNoteText = (cardTitle: string, text: string): string => `Prompt from card “${cardTitle}” (sendPrompt, confirmed by the human):\n${text}`;

export const promptConfirmText = (cardTitle: string, text: string): string =>
  `Card “${cardTitle}” wants to send this prompt to the agent:\n\n${text}\n\nSend it? Cancel mutes this card's prompts for ${PROMPT_MUTE_MS / 1000}s.`;

export type PromptMutes = Map<string, number>;

export const isPromptMuted = (mutes: PromptMutes, cardId: string, now: number): boolean => (mutes.get(cardId) ?? 0) > now;

export const mutePrompts = (mutes: PromptMutes, cardId: string, now: number): void => {
  mutes.set(cardId, now + PROMPT_MUTE_MS);
};
