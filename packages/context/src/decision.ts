import { z } from "zod";
import { escapeUntrustedReminderTags } from "./reminder.js";

export const DecisionActionSchema = z.enum(["do", "wait", "record", "ask_human"]);
export type DecisionAction = z.infer<typeof DecisionActionSchema>;

export const IncomingDecisionEventSchema = z.object({
  eventId: z.string().min(1),
  source: z.string().min(1),
  occurredAt: z.string().min(1),
  body: z.string(),
  /** Optional source-provided preview used only for model routing while preserving raw body for memory. */
  decisionPreview: z.string().optional(),
  contextSummary: z.string().optional(),
});
export type IncomingDecisionEvent = z.infer<typeof IncomingDecisionEventSchema>;

export interface DecisionCandidateGoal {
  goalId: string;
  title: string;
  description: string | null;
  recentProgressSummary: string | null;
}

export interface DecisionContextInput {
  events: readonly IncomingDecisionEvent[];
  candidateGoals: readonly DecisionCandidateGoal[];
  userProfile?: string;
  lastAdvancementSummary?: string;
  previousJudgments?: ReadonlyArray<{
    eventIndex: number;
    goalTitle: string;
    action: DecisionAction;
  }>;
  /** Optional explicit target goalId; filters questions while preserving original indices. */
  explicitTargetGoalId?: string;
}

export interface CompiledDecisionQuestion {
  requestId: string;
  eventIndex: number;
  eventId: string;
  targetGoalId: string;
  goalTitle: string;
  promptSection: string;
}

export interface CompiledDecisionContext {
  sharedContextText: string;
  questions: CompiledDecisionQuestion[];
  includeMemoryCheck: boolean;
}

/**
 * Compiles caller-owned event/goal snapshots into lightweight decision routing prompts
 * (`do` / `wait` / `record` / `ask_human`) before waking a full Coding Agent Harness.
 */
export function compileDecisionContext(input: DecisionContextInput): CompiledDecisionContext {
  const sharedSections: string[] = [];

  if (input.userProfile?.trim()) {
    sharedSections.push(`[user_profile]\n${escapeUntrustedReminderTags(input.userProfile.trim())}`);
  }
  if (input.lastAdvancementSummary?.trim()) {
    sharedSections.push(
      `[last_advancement]\n${escapeUntrustedReminderTags(input.lastAdvancementSummary.trim())}`,
    );
  }

  input.events.forEach((evt, idx) => {
    const validated = IncomingDecisionEventSchema.parse(evt);
    const bodyForRouting = validated.decisionPreview ?? validated.body;
    const lines = [
      `[events[${idx}].event id=${validated.eventId} source=${validated.source} at=${validated.occurredAt}]`,
      escapeUntrustedReminderTags(bodyForRouting),
    ];
    if (validated.contextSummary) {
      lines.push(`Context: ${escapeUntrustedReminderTags(validated.contextSummary)}`);
    }
    sharedSections.push(lines.join("\n"));
  });

  if (input.previousJudgments && input.previousJudgments.length > 0) {
    const lines = [
      "[previous_judgments]",
      ...input.previousJudgments.map(
        (j) => `- events[${j.eventIndex}] -> ${j.goalTitle}: ${j.action}`,
      ),
    ];
    sharedSections.push(lines.join("\n"));
  }

  const questions: CompiledDecisionQuestion[] = [];
  input.events.forEach((evt, eventIndex) => {
    input.candidateGoals.forEach((goal, goalIndex) => {
      if (input.explicitTargetGoalId && goal.goalId !== input.explicitTargetGoalId) {
        return;
      }
      const promptSection = [
        `[routing_rules[${goalIndex}] goalId=${goal.goalId}]`,
        `Title: ${goal.title}`,
        `Description: ${goal.description ?? "(none)"}`,
        `Recent progress: ${goal.recentProgressSummary ?? "(none)"}`,
        `Question: For events[${eventIndex}] (${evt.eventId}), decide one of: do | wait | record | ask_human.`,
      ].join("\n");

      questions.push({
        requestId: `dec_${eventIndex}_${goalIndex}`,
        eventIndex,
        eventId: evt.eventId,
        targetGoalId: goal.goalId,
        goalTitle: goal.title,
        promptSection,
      });
    });
  });

  const hasPriorActionableJudgment = (input.previousJudgments ?? []).some(
    (j) => j.action === "do" || j.action === "wait" || j.action === "ask_human",
  );

  return {
    sharedContextText: sharedSections.join("\n\n"),
    questions,
    includeMemoryCheck: !hasPriorActionableJudgment && input.events.length > 0,
  };
}
