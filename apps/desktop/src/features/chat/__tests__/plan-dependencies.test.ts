import { test, expect } from "vitest";
import { removeStep } from "../plan-dependencies";
test("deleting a step remaps dependencies without redirecting them", () => {
  const steps = ["A", "B", "C", "D"].map((text) => ({
    text,
    done: false,
    dependsOn: text === "D" ? [1, 2, 3] : [],
  }));
  expect(removeStep(steps, 1)[2]?.dependsOn).toEqual([1, 2]);
  expect(steps[3]?.dependsOn).toEqual([1, 2, 3]);
});
