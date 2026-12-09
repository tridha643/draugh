import { Context, type Effect } from "effect";
import type { AssetContent, StoredAsset } from "../domain/assets.ts";
import type { InternalError } from "./errors.ts";

/** Workspace-wide uploaded asset files, by validated `<id>.<ext>` name. */
export interface AssetStoreShape {
  /** The file's bytes, bumping its access time; `null` when absent. */
  readonly read: (name: string) => Effect.Effect<Uint8Array | null, InternalError>;
  /** Metadata and lazy byte stream for `/a/:id`, bumping LRU access time (debounced); `null` when absent. */
  readonly open: (name: string) => Effect.Effect<AssetContent | null, InternalError>;
  /** Bumps the access time; `false` when absent. */
  readonly touch: (name: string) => Effect.Effect<boolean, InternalError>;
  readonly list: () => Effect.Effect<ReadonlyArray<StoredAsset>, InternalError>;
  readonly write: (name: string, bytes: Uint8Array) => Effect.Effect<void, InternalError>;
  readonly remove: (name: string) => Effect.Effect<void, InternalError>;
}

export class AssetStore extends Context.Service<AssetStore, AssetStoreShape>()("draugh/ports/assets/AssetStore") {}
