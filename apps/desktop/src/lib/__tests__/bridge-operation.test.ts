import { expect, test, vi } from "vitest";
import { bridgeOperation } from "../bridge-operation";

test("pass the signal as a MyGo option and keep it outside the command", async () => {
  type Query = { search?: { term: string } };
  const call = vi.fn(async (_input: Query) => ({ search: [] as string[] }));
  const plain = vi.fn(async (_input: Query) => ({ search: ["plain"] }));
  const withOptions = vi.fn((_options: { signal: AbortSignal }) => call);
  const query = bridgeOperation(Object.assign(plain, { with: withOptions }));
  const controller = new AbortController();
  const { signal } = controller;
  await expect(query("search", { term: "fixture" }, signal)).resolves.toEqual([]);
  expect(withOptions).toHaveBeenCalledExactlyOnceWith({ signal });
  expect(call).toHaveBeenCalledExactlyOnceWith({ search: { term: "fixture" } });
  expect(plain).not.toHaveBeenCalled();
  controller.abort();
  await expect(query("search", { term: "cancelled" }, signal)).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(call).toHaveBeenCalledTimes(1);
});

test("one explicit zero value is a valid operation result", async () => {
  for (const value of [false, 0, "", []]) {
    const query = bridgeOperation(async (_input: { read?: object }) => ({ read: value }));
    await expect(query("read", {})).resolves.toEqual(value);
  }
});
