// @vitest-environment happy-dom
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { expect, it, vi } from "vitest";
import type { ConnectionStatus } from "../types";
import type { BoardStateHandle } from "./boardStateHandle";
import { useAgentFeedback, type AgentFeedback } from "./useAgentFeedback";

function feedbackFor(status: ConnectionStatus) {
  const showToast = vi.fn();
  const submitFeedback = vi.fn();
  const stateRef = { current: { client: { online: false, board: "b" }, status, submitFeedback } as unknown as BoardStateHandle };
  let feedback: AgentFeedback | undefined;
  const Probe = () => {
    feedback = useAgentFeedback(stateRef, { current: null }, showToast);
    return null;
  };
  const root = createRoot(document.createElement("div"));
  flushSync(() => root.render(createElement(Probe)));
  root.unmount();
  return { feedback: feedback!, showToast, submitFeedback };
}

it("tells a denied visitor how to get access instead of calling them offline", async () => {
  const { feedback, showToast, submitFeedback } = feedbackFor("denied");
  await feedback.onSubmitReview();
  expect(await feedback.onSendMark("m1")).toBe(false);
  expect(showToast.mock.calls).toEqual([
    ["No access — sign in with an account this server allows"],
    ["No access — sign in with an account this server allows"],
  ]);
  expect(submitFeedback).not.toHaveBeenCalled();
});

it("keeps notes local when the server is really offline", async () => {
  const { feedback, showToast } = feedbackFor("offline");
  await feedback.onSubmitReview();
  await feedback.onSendMark("m1");
  expect(showToast.mock.calls).toEqual([
    ["Offline — notes stay local until reconnected"],
    ["Offline — note stays local until reconnected"],
  ]);
});
