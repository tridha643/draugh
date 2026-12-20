import { createHash } from "node:crypto";
import { STATUS_CODES, type IncomingMessage } from "node:http";

/** RFC 6455 §1.3: the fixed GUID the server appends to `Sec-WebSocket-Key` before hashing. */
const HANDSHAKE_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

const OPCODE_TEXT = 0x1;
const OPCODE_CLOSE = 0x8;
const OPCODE_PING = 0x9;
const FIN = 0x80;
const SHORT_LENGTH_MAX = 125;
const MEDIUM_LENGTH_MAX = 0xffff;

export const websocketAccept = (key: string): string =>
  createHash("sha1").update(`${key}${HANDSHAKE_GUID}`).digest("base64");

/** Whether the request asks for a WebSocket upgrade (`Upgrade: websocket`, any case). */
export const isWebSocketUpgrade = (req: IncomingMessage): boolean => req.headers.upgrade?.toLowerCase() === "websocket";

/** The `101 Switching Protocols` handshake for a client `Sec-WebSocket-Key`. */
export const handshakeResponse = (key: string): string =>
  [
    "HTTP/1.1 101 Switching Protocols",
    "Upgrade: websocket",
    "Connection: Upgrade",
    `Sec-WebSocket-Accept: ${websocketAccept(key)}`,
    "",
    "",
  ].join("\r\n");

/** A plain HTTP error written on the raw socket before any upgrade. */
export const rejectResponse = (status: number, body: string, headers: Readonly<Record<string, string>> = {}): string =>
  [
    `HTTP/1.1 ${status} ${STATUS_CODES[status] ?? "Error"}`,
    "Content-Type: application/json; charset=utf-8",
    `Content-Length: ${Buffer.byteLength(body)}`,
    ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`),
    "Connection: close",
    "",
    body,
  ].join("\r\n");

const headerLength = (length: number): number =>
  length <= SHORT_LENGTH_MAX ? 2 : length <= MEDIUM_LENGTH_MAX ? 4 : 10;

const writeFrameHeader = (buf: Buffer, opcode: number, length: number): number => {
  buf[0] = FIN | opcode;
  if (length <= SHORT_LENGTH_MAX) {
    buf[1] = length;
    return 2;
  }
  if (length <= MEDIUM_LENGTH_MAX) {
    buf[1] = 126;
    buf.writeUInt16BE(length, 2);
    return 4;
  }
  buf[1] = 127;
  buf.writeBigUInt64BE(BigInt(length), 2);
  return 10;
};

/** Single-allocation unfragmented, unmasked server-to-client UTF-8 text frame. */
export const textFrame = (text: string): Buffer => {
  const length = Buffer.byteLength(text, "utf8");
  const buf = Buffer.allocUnsafe(headerLength(length) + length);
  const offset = writeFrameHeader(buf, OPCODE_TEXT, length);
  buf.write(text, offset, length, "utf8");
  return buf;
};

/** Keeps idle proxies from closing the socket; browsers answer with a pong on their own. */
export const PING_FRAME: Buffer = Buffer.from([FIN | OPCODE_PING, 0]);

export const CLOSE_FRAME: Buffer = Buffer.from([FIN | OPCODE_CLOSE, 0]);

/** A client frame's bytes before its payload: opcode, length and the 4-byte mask. */
const CLIENT_HEADER_LENGTH = 6;

/** Whether a client chunk holds a close frame, which may follow a pong. The live feed ignores every other frame. */
export const hasCloseFrame = (chunk: Buffer): boolean => {
  for (let at = 0; at < chunk.length;) {
    if (chunk.readUInt8(at) % 16 === OPCODE_CLOSE) return true;
    const size = (chunk[at + 1] ?? 0) % 128;
    if (size > SHORT_LENGTH_MAX) return false;
    at += CLIENT_HEADER_LENGTH + size;
  }
  return false;
};
