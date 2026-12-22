import { describe, expect, it } from "vitest";
import { originOf } from "./cli-context.ts";

describe("cli/cli-context originOf", () => {
  it("brackets IPv6 hosts only", () => {
    expect(originOf("::1", 4242)).toBe("http://[::1]:4242");
    expect(originOf("127.0.0.1", 4242)).toBe("http://127.0.0.1:4242");
  });
});
