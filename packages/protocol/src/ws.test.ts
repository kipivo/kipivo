import { expect, test } from "bun:test";
import fixtures from "../fixtures/ws-messages.json";
import { aiReview, runEvent, streamRunEvent, visualPreviewManifest } from "./run";
import { runnerMessage, runStart, serverMessage } from "./ws";

for (const [name, { direction, message }] of Object.entries(fixtures)) {
  test(`wire fixture ${name}`, () => {
    const schema = direction === "runner" ? runnerMessage : serverMessage;
    expect<unknown>(schema.parse(message)).toEqual(message);
    if (message.type !== "ping" && message.type !== "pong") {
      const other = direction === "runner" ? serverMessage : runnerMessage;
      expect(other.safeParse(message).success).toBe(false);
    }
  });
}

test("run.start accepts only the declared fields", () => {
  for (const key of ["command", "env", "path", "local_path", "cwd", "commands"]) {
    expect(runStart.safeParse({ ...fixtures.start.message, [key]: "forbidden" }).success).toBe(
      false,
    );
  }
});

test("an older hello can omit cleanup push capability", () => {
  const { cleanup_push, ...capabilities } = fixtures.hello.message.capabilities;
  expect(cleanup_push).toBe(true);
  const legacy = { ...fixtures.hello.message, capabilities };
  expect<unknown>(runnerMessage.parse(legacy)).toEqual(legacy);
  expect(
    runnerMessage.safeParse({ ...legacy, capabilities: { ...capabilities, cleanup_push: false } })
      .success,
  ).toBe(false);
});

test("run.cleanup accepts only the run ID", () => {
  expect(serverMessage.safeParse({ ...fixtures.cleanup.message, path: "/tmp" }).success).toBe(
    false,
  );
  expect(serverMessage.safeParse({ ...fixtures.cleanup.message, run_id: "../tmp" }).success).toBe(
    false,
  );
});

test("a runner approval decision cannot carry replacement operation data", () => {
  for (const field of ["target", "command", "env", "path"]) {
    expect(
      serverMessage.safeParse({ ...fixtures.approvalDecision.message, [field]: "replace" }).success,
    ).toBe(false);
  }
  expect(
    serverMessage.safeParse({ ...fixtures.approvalDecision.message, request_id: "malformed" })
      .success,
  ).toBe(false);
  expect(
    runnerMessage.safeParse({ ...fixtures.approvalRequest.message, kind: "merge_diff" }).success,
  ).toBe(false);
});

test("known stream events reject malformed payloads without falling back to legacy events", () => {
  for (const event of fixtures.streamingEvents.message.events) {
    expect<unknown>(streamRunEvent.parse(event)).toEqual(event);
    expect(runEvent.safeParse({ ...event, payload: {} }).success).toBe(false);
    expect(
      runEvent.safeParse({ ...event, payload: { ...event.payload, command: "not allowed" } })
        .success,
    ).toBe(false);
  }
  const [message] = fixtures.streamingEvents.message.events;
  expect(runEvent.safeParse({ ...message, payload: { text: "a".repeat(32_001) } }).success).toBe(
    false,
  );
  expect(runEvent.safeParse({ ...message, payload: { text: "a\0b" } }).success).toBe(false);
  expect(runEvent.parse({ seq: 1, kind: "output", payload: null }).payload).toBeNull();
});

test("checkpoint capability is opt-in and absent from legacy hellos", () => {
  const hello = fixtures.checkpointHello.message;
  const { checkpoints, ...legacy } = hello.capabilities;
  expect(checkpoints).toBe(true);
  const parsed = runnerMessage.parse({ ...hello, capabilities: legacy });
  expect(parsed.type).toBe("hello");
  if (parsed.type === "hello") expect<unknown>(parsed.capabilities).toEqual(legacy);
  for (const invalid of [false, null])
    expect(
      runnerMessage.safeParse({ ...hello, capabilities: { ...legacy, checkpoints: invalid } })
        .success,
    ).toBe(false);
});

test("checkpoint restore accepts only the run ID and validated target SHA", () => {
  const command = fixtures.restoreCheckpoint.message;
  for (const field of ["command", "env", "local_path", "path", "credential", "runner_token"])
    expect(serverMessage.safeParse({ ...command, [field]: "forbidden" }).success).toBe(false);
  expect(serverMessage.safeParse({ ...command, target_sha: "refs/heads/main" }).success).toBe(
    false,
  );
  expect(
    runnerMessage.safeParse({ ...fixtures.checkpointRestored.message, branch: "main" }).success,
  ).toBe(false);
});

test("merge strategies are capability-gated and only accept fixed values", () => {
  for (const strategy of ["squash", "rebase", "merge"]) {
    const frame = { ...fixtures.mergeWithStrategy.message, strategy };
    expect<unknown>(serverMessage.parse(frame)).toEqual(frame);
  }
  expect(
    serverMessage.safeParse({ ...fixtures.mergeWithStrategy.message, strategy: "fast-forward" })
      .success,
  ).toBe(false);
  expect(
    serverMessage.safeParse({ ...fixtures.mergeWithStrategy.message, command: "forbidden" })
      .success,
  ).toBe(false);
  const hello = fixtures.mergeStrategyHello.message;
  expect(
    runnerMessage.safeParse({
      ...hello,
      capabilities: { ...hello.capabilities, merge_strategies: false },
    }).success,
  ).toBe(false);
});

test("Runner timing frames use bounded durations and separate host queue and review data", () => {
  const finished = fixtures.finishedWithTimings.message;
  expect(runnerMessage.safeParse({ ...finished, timings: { queuedMs: 500 } }).success).toBe(false);
  expect(runnerMessage.safeParse({ ...finished, timings: { executorMs: -1 } }).success).toBe(false);
  expect(
    runnerMessage.safeParse({ ...finished, timings: { executorMs: 3_000_000_000 } }).success,
  ).toBe(false);
  expect(
    runnerMessage.safeParse({ ...fixtures.rawTerminalLog.message, kind: "ai_review" }).success,
  ).toBe(false);
  expect(
    aiReview.parse({
      risk: "medium",
      summary: "Verify input limits.",
      security: ["Validate data."],
      missingTests: [],
      breakingChanges: [],
    }).risk,
  ).toBe("medium");
  const hello = fixtures.evidenceHello.message;
  expect(
    runnerMessage.safeParse({
      ...hello,
      capabilities: { ...hello.capabilities, run_evidence: false },
    }).success,
  ).toBe(false);
});

test("visual preview manifests bound the total images and disallow empty or duplicate evidence", () => {
  const manifest = visualPreviewManifest.parse(JSON.parse(fixtures.visualPreview.message.content));
  expect(visualPreviewManifest.parse(manifest)).toEqual(manifest);
  const [first] = manifest.items;
  expect(first).toBeDefined();
  expect(visualPreviewManifest.safeParse({ items: [{ label: "No evidence" }] }).success).toBe(
    false,
  );
  expect(
    visualPreviewManifest.safeParse({
      items: [{ ...first, afterFileId: first!.beforeFileId!.toUpperCase() }],
    }).success,
  ).toBe(false);
  const items = Array.from({ length: 6 }, (_, index) => {
    const id = (suffix: string) => `018f47ca-d1b0-7ec0-81a2-1111111111${suffix}`;
    return { label: `View ${index}`, beforeFileId: id(`1${index}`), afterFileId: id(`2${index}`) };
  });
  expect(visualPreviewManifest.safeParse({ items: items.slice(0, 5) }).success).toBe(true);
  expect(visualPreviewManifest.safeParse({ items }).success).toBe(false);
});

test("account profile labels are opt-in and cannot represent a local path", () => {
  const hello = fixtures.profileHello.message;
  expect<unknown>(runnerMessage.parse(fixtures.hello.message)).toEqual(fixtures.hello.message);
  for (const profile of ["/Users/example", "../custom", "account/key", "a".repeat(81), null]) {
    expect(serverMessage.safeParse({ ...fixtures.profileStart.message, profile }).success).toBe(
      false,
    );
    expect(
      runnerMessage.safeParse({
        ...hello,
        capabilities: {
          ...hello.capabilities,
          executor_profiles: { mock: [profile] },
        },
      }).success,
    ).toBe(false);
  }
});

test("Runner labels are bounded optional routing metadata", () => {
  const hello = fixtures.labeledHello.message;
  expect<unknown>(runnerMessage.parse(hello)).toEqual(hello);
  const parsedHello = runnerMessage.parse(fixtures.hello.message);
  expect(parsedHello.type).toBe("hello");
  if (parsedHello.type === "hello") expect(parsedHello.capabilities.labels).toBeUndefined();
  for (const labels of [
    null,
    ["../gpu"],
    ["GPU"],
    ["_gpu"],
    ["a".repeat(49)],
    Array(33).fill("gpu"),
  ]) {
    expect(
      runnerMessage.safeParse({ ...hello, capabilities: { ...hello.capabilities, labels } })
        .success,
    ).toBe(false);
  }
});
