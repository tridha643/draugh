import type { ConnectionStatus } from "../../types";
import type { DeskEvent } from "./deskEvents";

export function linkStatus(
  previous: ConnectionStatus,
  signal: "open" | "drop",
  boardLoaded: boolean,
  denied = false,
): ConnectionStatus {
  if (signal === "open") return "live";
  const wasReachable = previous === "live" || previous === "reconnecting" || boardLoaded;
  if (wasReachable) return "reconnecting";
  return denied ? "denied" : "offline";
}

export interface LiveFeed {
  readonly since: number;
  readonly onEvent: (event: DeskEvent) => void;
  readonly onStatus: (status: ConnectionStatus) => void;
  readonly onReconnect?: () => void;
}

export interface LiveLink {
  readonly opened: () => void;
  readonly message: (type: string, data: string, lastEventId: string) => void;
  readonly lost: (closedForGood: boolean) => void;
}
