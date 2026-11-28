import { randomUUID } from "node:crypto";
import { BrowserError, browserInput, invalidRequest, reasons } from "./browser-wire.mjs";

export const leaseMs = 30_000;
const observationMs = 120_000;
const safeId = /^[a-zA-Z0-9_-]{1,128}$/;

export function createBrowserControl(
  browser,
  requestTakeover,
  { monotonicTime = () => performance.now(), wallTime = Date.now } = {},
) {
  let pending = Promise.resolve();
  let lease;
  let observation;
  let nextHelp = new Map();

  async function ask(reason) {
    observation = undefined;
    if ((nextHelp.get(reason) ?? -1) <= monotonicTime()) {
      await requestTakeover(reason);
      nextHelp.set(reason, monotonicTime() + leaseMs);
    }
    return { takeoverRequired: reason };
  }

  function resetLease() {
    lease = undefined;
    observation = undefined;
    nextHelp = new Map();
  }

  function liveLease(approvalId, leaseId) {
    if (!lease || lease.approvalId !== approvalId || lease.id !== leaseId) {
      throw new BrowserError("lease_lost", "Your browser control lease has expired.");
    }
  }

  async function handleAdmin(request) {
    if (request.op === "observe") return browser.snapshot();
    if (request.op === "status") return { leaseActive: Boolean(lease) };
    const { approvalId, leaseId } = request;
    if (approvalId !== undefined && (typeof approvalId !== "string" || !safeId.test(approvalId))) {
      throw invalidRequest();
    }
    if (request.op === "revoke") {
      if (approvalId === undefined) throw invalidRequest();
      if (lease?.approvalId === approvalId) resetLease();
      return {};
    }
    if (typeof leaseId !== "string" || !safeId.test(leaseId)) throw invalidRequest();
    switch (request.op) {
      case "claim":
        if (lease && (lease.id !== leaseId || lease.approvalId !== approvalId)) {
          throw new BrowserError("lease_busy", "Another user controls the browser.");
        }
        observation = undefined;
        lease = { id: leaseId, approvalId, expiresAt: monotonicTime() + leaseMs };
        return { expiresAt: new Date(wallTime() + leaseMs).toISOString() };
      case "renew":
        liveLease(approvalId, leaseId);
        lease.expiresAt = monotonicTime() + leaseMs;
        return { expiresAt: new Date(wallTime() + leaseMs).toISOString() };
      case "input":
        liveLease(approvalId, leaseId);
        await browser.input(browserInput(request.input, false));
        return {};
      case "release":
        liveLease(approvalId, leaseId);
        resetLease();
        return {};
      default:
        throw invalidRequest();
    }
  }

  async function handleAgent(request) {
    if (lease) throw new BrowserError("human_control", "A human currently controls the browser.");
    if (request.op === "request_help") {
      if (!reasons.includes(request.reason)) throw invalidRequest();
      return ask(request.reason);
    }
    if (request.op === "observe") {
      observation = undefined;
      const before = await browser.takeoverReason();
      if (before) return ask(before);
      const frame = await browser.snapshot();
      const after = await browser.takeoverReason();
      if (after) return ask(after);
      const token = randomUUID();
      observation = { token, expiresAt: monotonicTime() + observationMs };
      return { ...frame, token };
    }
    if (request.op === "act") {
      if (
        !observation ||
        observation.token !== request.token ||
        observation.expiresAt <= monotonicTime()
      ) {
        throw new BrowserError("observation_required", "Observe the browser again before acting.");
      }
      const input = browserInput(request.input, true);
      observation = undefined;
      const reason = await browser.takeoverReason();
      if (reason) return ask(reason);
      await browser.input(input);
      return {};
    }
    throw invalidRequest();
  }

  return (role, request, isCurrent = () => true) => {
    // Expiry, authorization and I/O run together so a queued input cannot cross a lease change.
    const result = pending.then(() => {
      if (!isCurrent()) throw new BrowserError("request_abandoned", "The browser request ended.");
      if (lease && lease.expiresAt <= monotonicTime()) resetLease();
      if (role === "admin") return handleAdmin(request);
      return handleAgent(request);
    });
    pending = result.catch(() => {});
    return result;
  };
}
