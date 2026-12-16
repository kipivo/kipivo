import type { PlanStep } from "../../mygo.gen";

// Dependencies are displayed as one-based step numbers. Keep edges pointing at
// the same surviving steps when an earlier step is deleted.
export function removeStep(steps: PlanStep[], index: number) {
  return steps
    .filter((_, i) => i !== index)
    .map((step) => ({
      ...step,
      dependsOn: step.dependsOn
        ?.filter((n) => n !== index + 1)
        .map((n) => (n > index + 1 ? n - 1 : n)),
    }));
}
