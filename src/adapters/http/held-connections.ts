import type { Writable } from "node:stream";
import type { InstanceId } from "../../domain/board.ts";
import { UnavailableError } from "../../ports/errors.ts";

const HOLD_RETRY_AFTER_SECONDS = 5;

export interface HoldGate {
  readonly count: () => number;
  /**
   * Takes a slot or throws `UnavailableError`; the returned release is idempotent. Check that the client is still
   * connected first: once its `close` event has fired, nothing would release the slot.
   */
  readonly acquire: () => () => void;
}

export const createHoldGate = (max: number): HoldGate => {
  let held = 0;
  return {
    count: () => held,
    acquire: () => {
      if (held >= max) {
        throw new UnavailableError({
          message: `held-connection cap (${max}) reached`,
          retryAfterSeconds: HOLD_RETRY_AFTER_SECONDS,
        });
      }
      held += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        held -= 1;
      };
    },
  };
};

export interface AgentConnections {
  readonly add: (instance: InstanceId, connection: Writable) => void;
  readonly close: (instance: InstanceId) => void;
}

/** Tokens are checked when a request starts, so a revoke has to cut off whatever the agent still has open. */
export const createAgentConnections = (): AgentConnections => {
  const open = new Map<Writable, InstanceId>();
  return {
    add: (instance, connection) => {
      if (connection.destroyed) return;
      open.set(connection, instance);
      connection.once("close", () => open.delete(connection));
    },
    close: (instance) => {
      for (const [connection, owner] of open) if (owner === instance) connection.destroy();
    },
  };
};
