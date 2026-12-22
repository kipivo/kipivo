import { expect, test, vi } from "vitest";
import type { Turn } from "../../lib/agent.js";
import { createTurnGate } from "./turn-gate.js";

function fakeTurn(): Turn {
  return { finished: Promise.resolve(), stop: async () => true };
}

test("runChange serializes exclusive transitions and always clears changing on throw", async () => {
  const states: boolean[] = [];
  const gate = createTurnGate((changing) => states.push(changing));
  const pending = Promise.withResolvers<void>();

  const first = gate.runChange(async () => {
    expect(gate.isBusy()).toBe(true);
    expect(await gate.runChange(async () => "ignored")).toBeUndefined();
    await pending.promise;
    return "ok";
  });
  pending.resolve();
  expect(await first).toBe("ok");
  expect(gate.isBusy()).toBe(false);

  await expect(
    gate.runChange(async () => {
      throw new Error("boom");
    }),
  ).rejects.toThrow("boom");
  expect(gate.isBusy()).toBe(false);
  expect(states).toEqual([true, false, true, false]);
});

test("stop and intervene scope strictly to the active turn", () => {
  const onChanging = vi.fn();
  const gate = createTurnGate(onChanging);
  const first = fakeTurn();
  const second = fakeTurn();

  expect(gate.beginStop(false)).toBeNull();
  gate.beginTurn(first);
  expect(gate.isBusy()).toBe(true);
  expect(gate.beginStop(true)).toBe(first);
  expect(gate.beginStop(true)).toBeNull();
  expect(gate.isInterrupted()).toBe(true);

  gate.finishTurn();
  expect(gate.isBusy()).toBe(false);
  expect(gate.isInterrupted()).toBe(false);

  gate.beginTurn(second);
  expect(gate.cancelStop(first, true)).toBe(false);
  expect(gate.beginStop(true)).toBe(second);
  expect(gate.cancelStop(second, true)).toBe(true);
  expect(gate.isInterrupted()).toBe(false);
  expect(gate.beginStop(false)).toBe(second);
});
