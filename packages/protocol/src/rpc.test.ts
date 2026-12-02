import { expect, test } from "bun:test";
import { isContractProcedure } from "@orpc/contract";
import { contract, getRpcOperation } from "./rpc";

test("classifies every procedure without changing Runner or sensitive operation policy", () => {
  const runners: string[] = [];
  const sensitive: string[] = [];
  function verify(router: Record<string, unknown>, prefix = "") {
    for (const [name, node] of Object.entries(router)) {
      const path = prefix + name;
      if (!isContractProcedure(node)) {
        verify(node as Record<string, unknown>, `${path}/`);
        continue;
      }
      const policy = getRpcOperation(path);
      expect(policy).toBeDefined();
      expect(["user", "runner"]).toContain(policy!.actor);
      expect(["read", "write", "sensitive"]).toContain(policy!.kind);
      expect(typeof policy!.rateLimit).toBe("boolean");
      if (policy!.actor === "runner") runners.push(path);
      if (policy!.kind === "sensitive") sensitive.push(path);
    }
  }
  verify(contract);
  expect(runners).toEqual(["binding/link", "binding/unlink"]);
  expect(sensitive.sort()).toEqual([
    "account/changePassword",
    "account/delete",
    "account/disableTwoFactor",
    "account/finishPasskeyProof",
    "account/preparePasskeyManagement",
  ]);
  expect(getRpcOperation("runs/listWorkspace")).toEqual({
    actor: "user",
    kind: "read",
    rateLimit: false,
  });
  expect(getRpcOperation("runs/listReviewComments")).toEqual({
    actor: "user",
    kind: "read",
    rateLimit: true,
  });
  expect(getRpcOperation("runs/dispatch")).toEqual({
    actor: "user",
    kind: "write",
    rateLimit: true,
  });
  expect(getRpcOperation("binding/unknown")).toBeUndefined();
});
