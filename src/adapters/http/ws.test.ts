import type { IncomingMessage } from "node:http";
import { describe, expect, it } from "vitest";
import {
  CLOSE_FRAME,
  PING_FRAME,
  handshakeResponse,
  hasCloseFrame,
  isWebSocketUpgrade,
  rejectResponse,
  textFrame,
  websocketAccept,
} from "./ws.ts";

const req = (headers: IncomingMessage["headers"]): IncomingMessage => ({ headers }) as IncomingMessage;

describe("adapters/http/ws", () => {
  it("computes the RFC 6455 accept key and handshake", () => {
    // RFC 6455 §1.3 worked example.
    expect(websocketAccept("dGhlIHNhbXBsZSBub25jZQ==")).toBe("s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");
    expect(handshakeResponse("dGhlIHNhbXBsZSBub25jZQ==")).toBe(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
        "Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n\r\n",
    );
  });

  it("recognizes a websocket upgrade in any case", () => {
    expect(isWebSocketUpgrade(req({ upgrade: "WebSocket" }))).toBe(true);
    expect(isWebSocketUpgrade(req({ upgrade: "h2c" }))).toBe(false);
    expect(isWebSocketUpgrade(req({}))).toBe(false);
  });

  it("writes a plain HTTP rejection with extra headers", () => {
    expect(rejectResponse(401, '{"e":1}', { "WWW-Authenticate": "Bearer" })).toBe(
      "HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: 7\r\n" +
        'WWW-Authenticate: Bearer\r\nConnection: close\r\n\r\n{"e":1}',
    );
    expect(rejectResponse(599, "é")).toBe(
      "HTTP/1.1 599 Error\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: 2\r\n" +
        "Connection: close\r\n\r\né",
    );
  });

  it("frames text with 7-bit, 16-bit, and 64-bit payload lengths", () => {
    expect([...textFrame("hi")]).toEqual([0x81, 2, 0x68, 0x69]);
    expect([...textFrame("x".repeat(125)).subarray(0, 2)]).toEqual([0x81, 125]);
    expect(textFrame("x".repeat(125)).length).toBe(127);
    expect([...textFrame("x".repeat(126)).subarray(0, 4)]).toEqual([0x81, 126, 0, 126]);
    expect(textFrame("x".repeat(126)).length).toBe(130);
    const mediumMax = textFrame("x".repeat(65_535));
    expect([...mediumMax.subarray(0, 4)]).toEqual([0x81, 126, 0xff, 0xff]);
    expect(mediumMax.length).toBe(65_539);
    const big = textFrame("x".repeat(65_536));
    expect([...big.subarray(0, 10)]).toEqual([0x81, 127, 0, 0, 0, 0, 0, 1, 0, 0]);
    expect(big.length).toBe(65_546);
    expect(big.subarray(10).toString("utf8")).toBe("x".repeat(65_536));
    const utf8 = textFrame("héllo 🚀");
    expect(utf8[0]).toBe(0x81);
    expect(utf8[1]).toBe(Buffer.byteLength("héllo 🚀", "utf8"));
    expect(utf8.subarray(2).toString("utf8")).toBe("héllo 🚀");
  });

  it("has empty ping and close frames and spots a client close frame", () => {
    expect([...PING_FRAME]).toEqual([0x89, 0]);
    expect([...CLOSE_FRAME]).toEqual([0x88, 0]);
    expect(hasCloseFrame(Buffer.from([0x88, 0x80, 1, 2, 3, 4]))).toBe(true);
    expect(hasCloseFrame(Buffer.from([0x08]))).toBe(true);
    expect(hasCloseFrame(Buffer.from([0x81, 0x80]))).toBe(false);
    expect(hasCloseFrame(Buffer.from([0x89, 0x80]))).toBe(false);
    expect(hasCloseFrame(Buffer.from([0x89]))).toBe(false);
    expect(hasCloseFrame(Buffer.alloc(0))).toBe(false);
  });

  it("spots a close frame that arrives behind other frames", () => {
    const mask = [1, 2, 3, 4];
    const pong = (size: number) => [0x8a, 0x80 + size, ...mask, ...Array.from({ length: size }, () => 0x88)];
    const close = [0x88, 0x80, ...mask];
    expect(hasCloseFrame(Buffer.from([...pong(0), ...close]))).toBe(true);
    expect(hasCloseFrame(Buffer.from([...pong(3), ...pong(125), ...close]))).toBe(true);
    expect(hasCloseFrame(Buffer.from([...pong(0), ...pong(3)]))).toBe(false);
    expect(hasCloseFrame(Buffer.from([0x82, 0xfe, ...Array.from({ length: 200 }, () => 0x88)]))).toBe(false);
  });
});
