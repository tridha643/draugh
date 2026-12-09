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

/** Header bytes for an unmasked server frame: 7-bit, 16-bit, or 64-bit payload length. */
const frameHeader = (opcode: number, length: number): Buffer => {
  if (length <= SHORT_LENGTH_MAX) return Buffer.from([FIN | opcode, length]);
  if (length <= MEDIUM_LENGTH_MAX) {
    const header = Buffer.alloc(4);
    header.writeUInt8(FIN | opcode, 0);
    header.writeUInt8(126, 1);
    header.writeUInt16BE(length, 2);
    return header;
  }
  const header = Buffer.alloc(10);
  header.writeUInt8(FIN | opcode, 0);
  header.writeUInt8(127, 1);
  header.writeBigUInt64BE(BigInt(length), 2);
  return header;
};

/** One unfragmented, unmasked server-to-client frame. */
const frame = (opcode: number, payload: Buffer): Buffer =>
  Buffer.concat([frameHeader(opcode, payload.length), payload]);

export const textFrame = (text: string): Buffer => frame(OPCODE_TEXT, Buffer.from(text));

/** Keeps idle proxies from closing the socket; browsers answer with a pong on their own. */
export const PING_FRAME: Buffer = frame(OPCODE_PING, Buffer.alloc(0));

export const CLOSE_FRAME: Buffer = frame(OPCODE_CLOSE, Buffer.alloc(0));

/** Whether a client chunk starts with a close frame; the live feed ignores every other client frame. */
export const isCloseFrame = (chunk: Buffer): boolean => chunk.length !== 0 && chunk.readUInt8(0) % 16 === OPCODE_CLOSE;
