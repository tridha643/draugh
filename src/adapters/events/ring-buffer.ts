import { DeskEvent } from "../../domain/api.ts";

export const createRingBuffer = (initial: DeskEvent[], capacity: number) => {
  let items = initial;
  let head = 0;

  const push = (event: DeskEvent): void => {
    items.push(event);
    if (items.length - head > capacity) head += 1;
    if (head >= capacity && head * 2 >= items.length) {
      items = items.slice(head);
      head = 0;
    }
  };

  const after = (since: number): DeskEvent[] => {
    const last = items[items.length - 1];
    if (items.length <= head || last === undefined || last.seq <= since) return [];
    const out: DeskEvent[] = [];
    for (let i = head; i < items.length; i += 1) {
      const event = items[i];
      if (event !== undefined && event.seq > since) out.push(event);
    }
    return out;
  };

  const last = (): number => items.at(-1)?.seq ?? 0;

  const floor = (): number => (items[head]?.seq ?? 1) - 1;

  return { push, after, last, floor };
};
