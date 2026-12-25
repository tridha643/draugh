// why: a poll asks who receives, reads its page and then hands it over, so another session can claim the board in between. Handing over checks the receiver in the same statement that saves the sequence. Not checked: a session asking again after a lost answer, sessions that end, page limits and connected T3 threads.
type Session = "a" | "b";
type Poll = "idle" | "listening" | "read";

const LAST_SEQ = 2;

let sent = 0;
let receiver: Session = "a";
let lastClaim: Session | null = null;
let handed = 0;
let cursor: Record<Session, number> = { a: 0, b: 0 };
let poll: Record<Session, Poll> = { a: "idle", b: "idle" };
let since: Record<Session, number> = { a: 0, b: 0 };
let head: Record<Session, number> = { a: 0, b: 0 };
let heard: Record<Session, number[]> = { a: [], b: [] };

export const submit = () => {
  if (sent < LAST_SEQ) sent += 1;
};

export const listen = (session: Session, claims: boolean) => {
  if (poll[session] !== "idle") return;
  if (claims) lastClaim = session;
  if (receiver !== session && !claims) {
    cursor = { ...cursor, [session]: Math.max(cursor[session], handed) };
    return;
  }
  since = { ...since, [session]: receiver === session ? cursor[session] : Math.max(cursor[session], handed) };
  receiver = session;
  poll = { ...poll, [session]: "listening" };
};

export const readPage = (session: Session) => {
  if (poll[session] !== "listening") return;
  head = { ...head, [session]: sent };
  poll = { ...poll, [session]: "read" };
};

export const handOver = (session: Session) => {
  if (poll[session] !== "read") return;
  poll = { ...poll, [session]: "idle" };
  if (receiver !== session) return;
  const batch = [1, 2].filter((seq) => seq > since[session] && seq <= head[session]);
  heard = { ...heard, [session]: [...heard[session], ...batch] };
  cursor = { ...cursor, [session]: head[session] };
  handed = Math.max(handed, head[session]);
};

export const eachReviewIsHeardByOneSessionOnce = () => {
  const all = [...heard.a, ...heard.b];
  return all.every((seq, index) => all.indexOf(seq) === index);
};

export const everyHandedReviewWasHeard = () =>
  [1, 2].every((seq) => seq > handed || heard.a.includes(seq) || heard.b.includes(seq));

export const claimingTakesTheBoardOver = () => lastClaim === null || receiver === lastClaim;
