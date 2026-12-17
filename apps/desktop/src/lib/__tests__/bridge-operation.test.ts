import { expect, test } from "vitest";
import { bridgeOperation } from "../bridge-operation";

test("one explicit zero value is a valid operation result", async () => {
  for (const value of [false, 0, "", []]) {
    const query = bridgeOperation(async (_input: { read?: object }) => ({ read: value }));
    await expect(query("read", {})).resolves.toEqual(value);
  }
});
