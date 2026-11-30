import { expect, test } from "bun:test";
import { canTransition, isTerminal, runStatus } from "./run";

test("completed is reachable from execution and review, then has no outbound transitions", () => {
  expect(canTransition("running", "completed")).toBe(true);
  expect(canTransition("awaiting_review", "completed")).toBe(true);
  expect(isTerminal("completed")).toBe(true);
  for (const status of runStatus.options) expect(canTransition("completed", status)).toBe(false);
});
