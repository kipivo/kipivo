import assert from "node:assert/strict";
import test from "node:test";
import { canTransitionRun } from "./domain/index.js";
import { CommandEnvelopeSchema } from "./client/index.js";
import {
  CORE_TO_RUNNER_TYPES,
  CoreToRunnerMessageSchema,
  exportRunnerJsonSchemas,
  RUNNER_TO_CORE_TYPES,
} from "./runner/index.js";

const SAMPLE_DIGEST = "a".repeat(64);

test("run state transitions enforce legal state machine edges", () => {
  assert.equal(canTransitionRun("queued", "dispatching"), true);
  assert.equal(canTransitionRun("running", "awaiting_approval"), true);
  assert.equal(canTransitionRun("unknown", "succeeded"), true);
  assert.equal(canTransitionRun("succeeded", "merged"), true);
  assert.equal(canTransitionRun("merged", "running"), false);
  assert.equal(canTransitionRun("cancelled", "running"), false);
  assert.equal(canTransitionRun("queued", "merged"), false);
});

test("client CommandEnvelope validates digest-bound approvals and rejects malformed digests", () => {
  const valid = CommandEnvelopeSchema.safeParse({
    v: 1,
    commandId: "cmd_01",
    clientKind: "local",
    deviceId: "host-local-cli",
    workspaceId: "ws_01",
    issuedAt: "2026-12-11T08:00:00.000Z",
    expiresAt: "2026-12-11T08:05:00.000Z",
    nonce: "nonce-12345678",
    expectedVersion: 2,
    body: {
      type: "approval.respond",
      approvalId: "apr_01",
      decision: "allow",
      digest: SAMPLE_DIGEST,
      scopeGrant: "once",
    },
  });
  assert.equal(valid.success, true);

  const invalid = CommandEnvelopeSchema.safeParse({
    v: 1,
    commandId: "cmd_02",
    clientKind: "local",
    deviceId: "host-local-cli",
    workspaceId: "ws_01",
    issuedAt: "2026-12-11T08:00:00.000Z",
    expiresAt: "2026-12-11T08:05:00.000Z",
    nonce: "nonce-12345678",
    body: {
      type: "approval.respond",
      approvalId: "apr_01",
      decision: "allow",
      digest: "not-a-sha256",
    },
  });
  assert.equal(invalid.success, false);
});

test("runner protocol exports deterministic JSON schemas and covers PTY + lifecycle", () => {
  assert.ok(CORE_TO_RUNNER_TYPES.includes("pty.open"));
  assert.ok(CORE_TO_RUNNER_TYPES.includes("runner.shutdown"));
  assert.ok(RUNNER_TO_CORE_TYPES.includes("pty.snapshot"));
  assert.ok(RUNNER_TO_CORE_TYPES.includes("execution.reconcile.result"));

  const parsed = CoreToRunnerMessageSchema.parse({
    type: "pty.open",
    ptyId: "pty_01",
    owner: "human",
    cwd: "/tmp/repo",
    cols: 120,
    rows: 40,
  });
  assert.equal(parsed.type, "pty.open");

  const schemas = exportRunnerJsonSchemas();
  assert.equal(typeof schemas.coreToRunner, "object");
  assert.equal(typeof schemas.runnerToCore, "object");
});
