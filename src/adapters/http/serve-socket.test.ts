import { chmodSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { listenPrivate } from "./serve-socket.ts";

describe("adapters/http/serve-socket", () => {
  it("refuses a shared directory, wrong owner, or path already in use", async () => {
    const dir = mkdtempSync(join(tmpdir(), "desk-socket-"));
    const path = join(dir, "mcp.sock");
    writeFileSync(path, "");
    await expect(listenPrivate(createServer(), path)).rejects.toThrow("EADDRINUSE");
    const rootDir = "/root";
    if (process.getuid?.() !== 0 && (statSync(rootDir).mode & 0o077) === 0) {
      await expect(listenPrivate(createServer(), join(rootDir, "mcp.sock"))).rejects.toThrow(
        "A proxy socket requires a private directory owned by the server user",
      );
    }
    chmodSync(dir, 0o755);
    await expect(listenPrivate(createServer(), path)).rejects.toThrow(
      "A proxy socket requires a private directory owned by the server user",
    );
  });
});
