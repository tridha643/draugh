import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { bid, cid } from "../../../test/fakes.ts";
import { DEFAULT_RENDER_TOKEN_TTL_MS, createRenderTokenCodec } from "./render-token.ts";

describe("adapters/http/render-token", () => {
  const secret = Buffer.from("0123456789abcdef0123456789abcdef");

  it("signs and verifies a render token scoped to boardId, cardId, optional rev, and expiry", () => {
    let nowMs = 1_000_000;
    const codec = createRenderTokenCodec({ secret, now: () => nowMs });
    expect(DEFAULT_RENDER_TOKEN_TTL_MS).toBe(600_000);
    expect(codec.ttlMs).toBe(DEFAULT_RENDER_TOKEN_TTL_MS);

    const token = codec.sign({ boardId: bid("main"), cardId: cid("hero") });
    expect(codec.verify(token, { boardId: bid("main"), cardId: cid("hero"), rev: null })).toBe(true);
    expect(codec.verify(token, { boardId: bid("main"), cardId: cid("hero"), rev: "abc1234" })).toBe(true);
    expect(codec.verify(token, { boardId: bid("side"), cardId: cid("hero"), rev: null })).toBe(false);
    expect(codec.verify(token, { boardId: bid("main"), cardId: cid("other"), rev: null })).toBe(false);

    nowMs += DEFAULT_RENDER_TOKEN_TTL_MS - 1;
    expect(codec.verify(token, { boardId: bid("main"), cardId: cid("hero"), rev: null })).toBe(true);
    nowMs += 1;
    expect(codec.verify(token, { boardId: bid("main"), cardId: cid("hero"), rev: null })).toBe(false);
    nowMs += 100;
    expect(codec.verify(token, { boardId: bid("main"), cardId: cid("hero"), rev: null })).toBe(false);
  });

  it("enforces exact rev match when rev is bound into the token", () => {
    const codec = createRenderTokenCodec({ secret, ttlMs: 60_000, now: () => 500 });
    const revToken = codec.sign({ boardId: bid("side"), cardId: cid("plan"), rev: "v2" });
    expect(codec.verify(revToken, { boardId: bid("side"), cardId: cid("plan"), rev: "v2" })).toBe(true);
    expect(codec.verify(revToken, { boardId: bid("side"), cardId: cid("plan"), rev: "v1" })).toBe(false);
    expect(codec.verify(revToken, { boardId: bid("side"), cardId: cid("plan"), rev: null })).toBe(false);
    const nullRev = codec.sign({ boardId: bid("side"), cardId: cid("plan"), rev: null });
    expect(codec.verify(nullRev, { boardId: bid("side"), cardId: cid("plan"), rev: "any" })).toBe(true);
  });

  it("rejects malformed, tampered, wrong-secret, and invalid-payload tokens", () => {
    const codec = createRenderTokenCodec({ secret, now: () => 1_000 });
    const other = createRenderTokenCodec({ now: () => 1_000 });
    const scope = { boardId: bid("main"), cardId: cid("hero"), rev: null };
    const valid = codec.sign(scope);
    const [body = "", sig = ""] = valid.split(".");

    expect(codec.verify("", scope)).toBe(false);
    expect(codec.verify("nodot", scope)).toBe(false);
    expect(codec.verify(".leadingdot", scope)).toBe(false);
    expect(codec.verify(`${body}.${sig}.`, scope)).toBe(false);
    expect(codec.verify(`${body}.${sig}.extra`, scope)).toBe(false);
    expect(codec.verify(`${body}.short`, scope)).toBe(false);
    const flipped = `${sig.slice(0, -1)}${sig.endsWith("A") ? "B" : "A"}`;
    expect(codec.verify(`${body}.${flipped}`, scope)).toBe(false);
    expect(other.verify(valid, scope)).toBe(false);

    // Valid HMAC over a malformed JSON payload still fails schema decoding.
    const badBody = Buffer.from(JSON.stringify({ b: "BAD BOARD", c: "hero", exp: 9_999 }), "utf8").toString(
      "base64url",
    );
    const badSig = createHmac("sha256", secret).update(badBody).digest().toString("base64url");
    expect(codec.verify(`${badBody}.${badSig}`, scope)).toBe(false);
  });
});
