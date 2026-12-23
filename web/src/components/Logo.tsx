import type { ReactElement } from "react";

const MARK =
  "M16.5 8.2A2.5 2.5 0 0 1 20.4 6L68.9 36.2A3 3 0 0 1 70 37.5L83.5 67A3 3 0 0 1 80.5 71.3L58.2 69.3L48.5 51.9L59 44.7L54.4 31.2L39.2 44.4L19.9 50.4L28.9 61.4L40.5 56.3L50.2 73.7L40.2 93.7A3 3 0 0 1 35 94L17 66.9A3 3 0 0 1 16.5 65.3Z";

export function Logo({ size }: { readonly size: number }): ReactElement {
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" fill="currentColor" aria-hidden="true" focusable="false">
      <path d={MARK} />
    </svg>
  );
}
