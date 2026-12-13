import type { AssistantEvent, AssistantPolicy, Workflow } from "@kipivo/protocol/domain";

export type NotificationGateDecision = "notify_now" | "defer" | "in_app_only" | "suppress";

export interface NotificationGateInput {
  urgency: "high" | "normal" | "low";
  desktopActive: boolean;
  currentHour: number;
  quietStartHour: number;
  quietEndHour: number;
  recentCount: number;
  maxPerHour: number;
}

export interface NotificationGateResult {
  decision: NotificationGateDecision;
  reason: string;
}

/**
 * Pure wrap-around quiet window check shared by Core notification policy,
 * ProactiveOrchestrator, Assistant inbox, and BotPlan quiet hours.
 * Works identically for hour (0..23) or minute-of-day (0..1439) units.
 */
export function isWithinQuietWindow(current: number, start: number, end: number): boolean {
  if (start === end) return false;
  return start < end ? current >= start && current < end : current >= start || current < end;
}

/**
 * Single source of truth for noise-gated notification decisions (urgency override,
 * active-desktop suppression, quiet hours deferral, and hourly rate budget).
 */
export function evaluateNotificationGate(input: NotificationGateInput): NotificationGateResult {
  if (input.desktopActive && input.urgency !== "high") {
    return {
      decision: "in_app_only",
      reason: "Desktop session is active; avoid redundant remote push",
    };
  }
  if (
    isWithinQuietWindow(input.currentHour, input.quietStartHour, input.quietEndHour) &&
    input.urgency !== "high"
  ) {
    return {
      decision: "defer",
      reason: "Within configured quiet hours",
    };
  }
  if (input.recentCount >= input.maxPerHour && input.urgency !== "high") {
    return {
      decision: "suppress",
      reason: "Hourly notification frequency budget exceeded",
    };
  }
  return {
    decision: "notify_now",
    reason: "Passed urgency, quiet-hours, activity, and rate-budget checks",
  };
}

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
  { notify, busy }: { notify: boolean; busy: boolean },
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
  policy: Pick<AssistantPolicy, "notify" | "quietFrom" | "quietUntil" | "hourly">,
  { focused, localHour, recent }: { focused: boolean; localHour: number; recent: number },
) {
  if (!policy.notify) return "in_app";
  const { decision } = evaluateNotificationGate({
    urgency: "normal",
    desktopActive: focused,
    currentHour: localHour,
    quietStartHour: policy.quietFrom,
    quietEndHour: policy.quietUntil,
    recentCount: recent,
    maxPerHour: policy.hourly,
  });
  // The inbox retains over-budget items for the next window.
  if (decision === "in_app_only") return "in_app";
  return decision === "notify_now" ? "sent" : "deferred";
}
