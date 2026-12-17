import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { ScheduleProposal, ScheduleReceipt } from "../../../mygo.gen";
import { confirmSchedule, forgetPending, pendingID, pendingKey, recoverSchedule } from "../bridge";

const transport = vi.hoisted(() => ({ invoke: vi.fn(), query: vi.fn() }));
vi.mock("../../../mygo.gen", () => ({ Schedules: transport }));

const key = pendingKey("account-a", "origin");
const requestId = "request-1";
const proposal: ScheduleProposal = {
  operation: "create",
  route: "review",
  reviewId: "review-1",
  slots: 0,
};
const receipt: ScheduleReceipt = {
  operation: "create",
  requestId,
  reviewId: "review-1",
  scheduleId: "schedule-1",
  revision: 1,
};

describe("reviewed schedule confirmation", () => {
  beforeEach(() => {
    const data = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => data.set(k, v),
      removeItem: (k: string) => data.delete(k),
    });
    transport.query.mockReset();
    transport.invoke.mockReset();
  });
  afterEach(() => {
    forgetPending(key, requestId);
    vi.unstubAllGlobals();
  });
  test("reads one receipt after a lost acknowledgement without invoking twice", async () => {
    transport.invoke.mockRejectedValue(new Error("lost reply"));
    transport.query.mockResolvedValue({ receipt });
    await expect(confirmSchedule(key, proposal, requestId)).resolves.toEqual(receipt);
    expect(transport.invoke).toHaveBeenCalledExactlyOnceWith({
      create: { requestId, reviewId: proposal.reviewId },
    });
    expect(transport.query).toHaveBeenCalledExactlyOnceWith({ receipt: requestId });
    expect(pendingID(key)).toBeNull();
  });
  test.each([{ reviewId: "other" }, { operation: "replace" }])(
    "does not clear the draft on a conflicting receipt %o",
    async (change) => {
      transport.invoke.mockRejectedValue(new Error("schedule.request_conflict"));
      transport.query.mockResolvedValue({ receipt: { ...receipt, ...change } });
      await expect(confirmSchedule(key, proposal, requestId)).rejects.toThrow(
        "schedule.request_conflict",
      );
      expect(transport.invoke).toHaveBeenCalledTimes(1);
      expect(pendingID(key)).toBeNull();
    },
  );
  test.each([true, false])(
    "blocks a second confirmation with storage available=%s",
    async (available) => {
      if (!available) vi.stubGlobal("localStorage", undefined);
      transport.invoke.mockRejectedValue(new Error("lost reply"));
      transport.query.mockResolvedValue({ receipt: { ...receipt, requestId: "other" } });
      await expect(confirmSchedule(key, proposal, requestId)).rejects.toThrow("schedule.unknown");
      expect(pendingID(key)).toBe(requestId);
      expect(pendingID(pendingKey("account-b", "origin"))).toBeNull();
      expect(pendingID(pendingKey("account-a"))).toBeNull();
      await expect(confirmSchedule(key, proposal, "request-2")).rejects.toThrow("schedule.unknown");
      transport.query.mockResolvedValue({ receipt });
      await expect(recoverSchedule(key, requestId)).resolves.toEqual(receipt);
      expect(pendingID(key)).toBeNull();
      expect(transport.invoke).toHaveBeenCalledTimes(1);
    },
  );
});
