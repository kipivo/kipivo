import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { createBrowserControl, leaseMs } from "./browser-control.mjs";

const card = { approvalId: "approval-first", leaseId: "owner-first" };
const other = { approvalId: "approval-second", leaseId: "owner-second" };
const click = { type: "click", x: 100, y: 200 };
const frame = { image: "fixture", width: 1280, height: 800 };

function fixture(overrides = {}) {
  let now = 0;
  let sensitive;
  const actions = [];
  const requests = [];
  const control = createBrowserControl(
    {
      input: async (input) => {
        actions.push(input);
      },
      snapshot: async () => frame,
      takeoverReason: async () => sensitive,
      ...overrides,
    },
    async (reason) => {
      requests.push(reason);
    },
    { monotonicTime: () => now, wallTime: () => now },
  );
  return {
    admin: (op, data, isCurrent) => control("admin", { op, ...data }, isCurrent),
    agent: (op, data, isCurrent) => control("agent", { op, ...data }, isCurrent),
    advance: (elapsed) => {
      now += elapsed;
    },
    sensitive: (reason) => {
      sensitive = reason;
    },
    actions,
    requests,
  };
}

test("only the current human lease can write, and release requires fresh observation", async () => {
  const { admin, agent, actions } = fixture();
  const { token } = await agent("observe");
  assert.deepEqual(await admin("claim", card), { expiresAt: new Date(leaseMs).toISOString() });
  await assert.rejects(admin("claim", other), { code: "lease_busy" });
  assert.deepEqual(await admin("observe"), frame);
  await assert.rejects(agent("observe"), { code: "human_control" });
  await assert.rejects(agent("act", { token, input: click }), { code: "human_control" });
  await assert.rejects(admin("input", { ...other, input: click }), { code: "lease_lost" });
  await assert.rejects(admin("input", { ...other, leaseId: card.leaseId, input: click }), {
    code: "lease_lost",
  });
  await admin("input", { ...card, input: click });
  await admin("release", card);
  await assert.rejects(agent("act", { token, input: click }), { code: "observation_required" });
  const fresh = await agent("observe");
  await agent("act", { token: fresh.token, input: click });
  await assert.rejects(agent("act", { token: fresh.token, input: click }), {
    code: "observation_required",
  });
  assert.deepEqual(actions, [click, click]);
});

test("renew extends the lease and idle expiry invalidates all prior observations", async () => {
  const { admin, agent, advance, actions } = fixture();
  const { token } = await agent("observe");
  assert.deepEqual(await admin("status"), { leaseActive: false });
  await admin("claim", card);
  assert.deepEqual(await admin("status"), { leaseActive: true });
  advance(leaseMs - 1);
  assert.deepEqual(await admin("renew", card), {
    expiresAt: new Date(2 * leaseMs - 1).toISOString(),
  });
  advance(1);
  await assert.rejects(agent("act", { token, input: click }), { code: "human_control" });
  advance(leaseMs - 1);
  assert.deepEqual(await admin("status"), { leaseActive: false });
  await assert.rejects(admin("renew", card), { code: "lease_lost" });
  await assert.rejects(admin("input", { ...card, input: click }), { code: "lease_lost" });
  await assert.rejects(agent("act", { token, input: click }), { code: "observation_required" });
  const fresh = await agent("observe");
  await agent("act", { token: fresh.token, input: click });
  assert.deepEqual(actions, [click]);
});

test("claim queues behind an in-flight action and invalidates queued agent writes", async () => {
  let unblock;
  let writing = 0;
  const { admin, agent } = fixture({
    async input() {
      writing += 1;
      await new Promise((resolve) => {
        unblock = resolve;
      });
      writing -= 1;
    },
  });
  const { token } = await agent("observe");
  const active = agent("act", { token, input: click });
  await setImmediate();
  assert.equal(writing, 1);
  let claimed = false;
  const claim = admin("claim", card).then(() => {
    assert.equal(writing, 0);
    claimed = true;
  });
  const duplicate = assert.rejects(agent("act", { token, input: click }), {
    code: "human_control",
  });
  const abandoned = assert.rejects(
    admin("release", card, () => false),
    { code: "request_abandoned" },
  );
  await setImmediate();
  assert.equal(claimed, false);
  unblock();
  await Promise.all([active, claim, duplicate, abandoned]);
  await assert.rejects(agent("observe"), { code: "human_control" });
});

test("detected or explicit sensitive steps request help without returning the page", async () => {
  const { admin, agent, advance, sensitive, requests, actions } = fixture();
  const { token } = await agent("observe");
  sensitive("payment");
  assert.deepEqual(await agent("act", { token, input: click }), { takeoverRequired: "payment" });
  assert.deepEqual(await agent("observe"), { takeoverRequired: "payment" });
  assert.deepEqual(await admin("observe"), frame);
  assert.deepEqual(await agent("request_help", { reason: "captcha" }), {
    takeoverRequired: "captcha",
  });
  await assert.rejects(agent("request_help", { reason: "unknown" }), { code: "invalid_request" });
  advance(leaseMs);
  await agent("observe");
  assert.deepEqual(requests, ["payment", "captcha", "payment"]);
  assert.deepEqual(actions, []);
});

test("revocation only clears the lease belonging to the named takeover card", async () => {
  const { admin, agent } = fixture();
  await admin("claim", card);
  await admin("revoke", other);
  await assert.rejects(agent("observe"), { code: "human_control" });
  await admin("revoke", card);
  assert.ok((await agent("observe")).token);
  await assert.rejects(admin("renew", card), { code: "lease_lost" });
});

test("a page becoming sensitive during a capture is not returned to the executor", async () => {
  const { agent, sensitive, requests } = fixture({
    async snapshot() {
      sensitive("login");
      return frame;
    },
  });
  assert.deepEqual(await agent("observe"), { takeoverRequired: "login" });
  assert.deepEqual(requests, ["login"]);
});
