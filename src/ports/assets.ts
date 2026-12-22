import { Context, type Effect } from "effect";
import type { AssetContent, StoredAsset } from "../domain/assets.ts";
import type { InternalError } from "./errors.ts";

export interface AssetStoreShape {
  readonly read: (name: string) => Effect.Effect<Uint8Array | null, InternalError>;
  readonly open: (name: string) => Effect.Effect<AssetContent | null, InternalError>;
  readonly touch: (name: string) => Effect.Effect<boolean, InternalError>;
  readonly list: () => Effect.Effect<ReadonlyArray<StoredAsset>, InternalError>;
  readonly write: (name: string, bytes: Uint8Array) => Effect.Effect<void, InternalError>;
  readonly remove: (name: string) => Effect.Effect<void, InternalError>;
}

export class AssetStore extends Context.Service<AssetStore, AssetStoreShape>()("draugh/ports/assets/AssetStore") {}
