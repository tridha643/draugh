export function acceptsLayout(
  guard: { readonly instance: string; readonly seq?: number } | undefined,
  instance: string,
  seq: number,
): boolean {
  return guard === undefined || (guard.instance === instance && (guard.seq === undefined || guard.seq === seq));
}
