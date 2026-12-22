export const MAX_PROMPT_CHARS = 4000;
export const PROMPT_MUTE_MS = 30_000;
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

export const cleanPrompt = (text: string): string => text.replace(CONTROL_CHARS, "").trim().slice(0, MAX_PROMPT_CHARS);

export const promptNoteText = (cardTitle: string, text: string): string => `Prompt from card “${cardTitle}” (sendPrompt, confirmed by the human):\n${text}`;

export const promptConfirmText = (cardTitle: string, text: string): string =>
  `Card “${cardTitle}” wants to send this prompt to the agent:\n\n${text}\n\nSend it? Cancel mutes this card's prompts for ${PROMPT_MUTE_MS / 1000}s.`;

export type PromptMutes = Map<string, number>;

export const isPromptMuted = (mutes: PromptMutes, cardId: string, now: number): boolean => (mutes.get(cardId) ?? 0) > now;

export const mutePrompts = (mutes: PromptMutes, cardId: string, now: number): void => {
  mutes.set(cardId, now + PROMPT_MUTE_MS);
};
