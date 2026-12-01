import { Effect } from "effect";
import type { ApproveRequest, Caller, EnrollRequest, RevokeRequest } from "../domain/api.ts";
import { AuthStore } from "../ports/auth.ts";
import { requireHuman } from "./feedback.ts";

const POLL_INTERVAL = "1 second";

export const enrollAgent = Effect.fn(function* (req: EnrollRequest) {
  const auth = yield* AuthStore;
  return yield* auth.enroll(req);
});

/** Long-polls while the enrollment is `pending`, re-checking once a second for up to `waitSeconds`. */
export const pollAgentEnrollment = Effect.fn(function* (enrollmentId: string, waitSeconds = 0) {
  const auth = yield* AuthStore;
  let status = yield* auth.pollEnrollment(enrollmentId);
  for (let waited = 0; status.status === "pending" && waited < waitSeconds; waited += 1) {
    yield* Effect.sleep(POLL_INTERVAL);
    status = yield* auth.pollEnrollment(enrollmentId);
  }
  return status;
});

export const approveAgent = Effect.fn(function* (req: typeof ApproveRequest.Type, caller: Caller) {
  yield* requireHuman(caller, "approve agents");
  const auth = yield* AuthStore;
  return yield* auth.approve(req.userCode, req.scopes, caller.instance);
});

export const revokeAgent = Effect.fn(function* (req: typeof RevokeRequest.Type, caller: Caller) {
  yield* requireHuman(caller, "revoke agents");
  const auth = yield* AuthStore;
  return { revoked: yield* auth.revoke(req.instance) };
});

export const listAgentGrants = Effect.fn(function* (caller: Caller) {
  yield* requireHuman(caller, "list agent grants");
  const auth = yield* AuthStore;
  return yield* auth.listGrants();
});
