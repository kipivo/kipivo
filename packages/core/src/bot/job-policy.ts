import type { BotJob, BotJobStep, BotJobStepInput } from "@kipivo/protocol/domain";
export const activeStep = (s: BotJobStep) =>
  ["dispatching", "running", "awaiting_approval"].includes(s.status);
export const done = (s: BotJobStep) => s.status === "succeeded" || s.status === "accepted";
export const failed = (s: BotJobStep) =>
  s.status === "failed" || s.status === "uncertain" || s.status === "review_ready";
export function validateJobGraph(steps: BotJobStepInput[]) {
  const known = new Map(steps.map((s) => [s.id, s]));
  const complete = new Set<string>(),
    visiting = new Set<string>();
  function visit(id: string) {
    if (complete.has(id)) return;
    const step = known.get(id);
    if (!step || visiting.has(id) || new Set(step.dependsOn).size !== step.dependsOn.length)
      throw new Error("Invalid job graph");
    visiting.add(id);
    step.dependsOn.forEach(visit);
    visiting.delete(id);
    complete.add(id);
  }
  if (known.size !== steps.length) throw new Error("Invalid job graph");
  steps.forEach((s) => visit(s.id));
}

export function readyStep(job: BotJob, step: BotJobStep, busy: ReadonlySet<string>) {
  return (
    step.status === "queued" &&
    !busy.has(step.botId) &&
    job.steps.filter(activeStep).length < job.parallelism &&
    step.dependsOn.every((id) => job.steps.some((s) => s.id === id && done(s)))
  );
}
