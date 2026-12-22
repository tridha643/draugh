import type { Writable } from "node:stream";
import type { InstanceId } from "../../domain/board-ids.ts";
import { UnavailableError } from "../../ports/errors.ts";

const HOLD_RETRY_AFTER_SECONDS = 5;

export interface HoldGate {
  readonly count: () => number;
  // why: check that the client is still connected first, or nothing releases the slot after its `close` event.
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
