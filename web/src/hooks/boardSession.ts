import type { DeskClient } from "../engine/server-sync/deskClient";
import type { CanvasSaves } from "./useCanvasSaves";
import type { NoteSaves } from "./useNoteSaves";
import type { RemoteChanges } from "./useRemoteChanges";
import type { LiveBoard } from "./useVersionedBoard";

export interface BoardSession extends LiveBoard {
  client: DeskClient;
  canvas: CanvasSaves;
  noteSaves: NoteSaves;
  remoteChanges: RemoteChanges;
}
