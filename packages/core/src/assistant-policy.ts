import type { AssistantEvent, AssistantPolicy, Workflow } from "@kipivo/protocol/domain";

// Pure rules shared by the inbox, workflows and the notification scheduler.
export function initialDecision(event: AssistantEvent, policy: AssistantPolicy) {
  const urgent = ["failure", "approval", "check"].includes(event.kind);
  const decision: AssistantEvent["decision"] = urgent
    ? "ask_human"
    : event.kind === "completed"
      ? "record"
      : event.goalId && policy.follow
        ? "do"
        : "wait";
  return {
    decision,
    urgent,
    notify: urgent || event.kind === "inactive" || event.kind === "plugin",
  };
}

export function finalizeDecision(
  event: AssistantEvent,
  policy: AssistantPolicy,
  notify: boolean,
  busy: boolean,
) {
  const decision =
    event.kind === "approval"
      ? "ask_human"
      : event.decision === "do" && (busy || !policy.follow || !event.goalId || !event.suggestion)
        ? "wait"
        : event.decision;
  const delivery: AssistantEvent["delivery"] =
    policy.notify && (notify || event.kind === "approval") && decision !== "record"
      ? "pending"
      : "in_app";
  return { decision, delivery };
}

export function matchesWorkflow(flow: Workflow, event: AssistantEvent) {
  return (
    flow.enabled &&
    flow.trigger === event.kind &&
    (!flow.source || flow.source === event.source) &&
    (!flow.projectId || flow.projectId === event.projectId) &&
    (!flow.decision || flow.decision === event.decision)
  );
}

export function noticeDelivery(
  policy: AssistantPolicy,
  focused: boolean,
  localHour: number,
  recent: number,
) {
  if (!policy.notify || focused) return "in_app";
  const quiet =
    policy.quietFrom > policy.quietUntil
      ? localHour >= policy.quietFrom || localHour < policy.quietUntil
      : localHour >= policy.quietFrom && localHour < policy.quietUntil;
  return quiet || recent >= policy.hourly ? "deferred" : "sent";
}
