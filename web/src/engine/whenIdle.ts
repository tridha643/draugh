export function whenIdle(task: () => void, timeout: number, delayWithoutIdle: number): () => void {
  if (typeof requestIdleCallback !== "function") {
    const timer = setTimeout(task, delayWithoutIdle);
    return () => clearTimeout(timer);
  }
  const handle = requestIdleCallback(task, { timeout });
  return () => cancelIdleCallback(handle);
}
