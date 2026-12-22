import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished, test } from "vitest";
import { createKernel, type Update } from "./kernel.js";
import { configure } from "./model.js";
import { endpoint, stream, type Request } from "./test-support/server.js";

async function setup(handler: Parameters<typeof endpoint>[0], write = false) {
  const config = await endpoint(handler);
  const root = await realpath(await mkdtemp(join(tmpdir(), "kipivo-agent-")));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const events: Update[] = [];
  const kernel = createKernel(
    configure(config),
    { root, access: write ? "workspaceWrite" : "readOnly" },
    (event) => events.push(event),
  );
  return { kernel, root, events };
}

test("Pi streams a tool result into the next request and retains context across prompts", async () => {
  const requests: Request[] = [];
  const { kernel, root, events } = await setup((body, response) => {
    requests.push(body);
    if (requests.length === 1) stream(response, { name: "read", args: { path: "example.txt" } });
    else stream(response, ["ok", "!"]);
  });
  await writeFile(join(root, "example.txt"), "fixture");
  assert.equal(await kernel.prompt("first"), undefined);
  assert.equal(requests.length, 2);
  assert.deepEqual(
    requests[0]?.tools?.map((item) => item.function.name),
    ["list", "read"],
  );
  assert.equal(requests[1]?.messages.at(-1)?.role, "tool");
  assert.equal(requests[1]?.messages.at(-1)?.content, "fixture");
  assert.deepEqual(events.slice(0, 4), [
    { type: "step", sequence: 1, kind: "read", status: "running" },
    { type: "step", sequence: 1, kind: "read", status: "succeeded" },
    { type: "message", text: "ok" },
    { type: "delta", text: "!" },
  ]);
  assert.deepEqual(events.at(-1), {
    type: "usage",
    used: 120,
    window: 8192,
    estimated: false,
    compactions: 0,
    canCompact: true,
  });
  assert.equal(await kernel.prompt("follow-up"), undefined);
  assert.equal(requests[2]?.messages.at(-2)?.content, "ok!");
  assert.equal(JSON.stringify(events).includes("fixture"), false);
});

test("write access registers project edits, and read-only mode refuses a fabricated write", async () => {
  for (const granted of [false, true]) {
    let count = 0;
    const { kernel, root } = await setup((_body, response) => {
      if (++count === 1)
        stream(response, { name: "write", args: { path: "src/test.txt", content: "before" } });
      else if (count === 2 && granted)
        stream(response, {
          name: "edit",
          args: { path: "src/test.txt", before: "before", after: "after" },
        });
      else stream(response, ["ok"]);
    }, granted);
    assert.equal(await kernel.prompt("make a file"), undefined);
    const file = readFile(join(root, "src/test.txt"), "utf8");
    if (granted) assert.equal(await file, "after");
    else await assert.rejects(file, { code: "ENOENT" });
  }
});

test("automatic and manual summaries stay private, survive subsequent turns, and use no tools", async () => {
  for (const manual of [true, false]) {
    const requests: Request[] = [];
    const { kernel, events } = await setup((body, response) => {
      requests.push(body);
      if (!body.tools) stream(response, ["private notes"]);
      else stream(response, ["answer"], requests.length === 1 && !manual ? 5500 : 100);
    });
    assert.equal(await kernel.prompt("initial task"), undefined);
    if (manual) assert.equal(await kernel.compact(), undefined);
    assert.equal(await kernel.prompt("next task"), undefined);
    assert.equal(await kernel.prompt("last task"), undefined);
    assert.equal(requests.length, 4);
    assert.equal(requests[1]?.tools, undefined);
    assert.ok(JSON.stringify(requests[1]?.messages.at(-1)?.content).includes("initial task"));
    assert.equal(
      JSON.stringify(requests[1]?.messages.at(-1)?.content).includes("next task"),
      false,
    );
    for (const request of requests.slice(2)) {
      const history = JSON.stringify(request.messages);
      assert.ok(history.includes("private notes") && !history.includes("initial task"));
      assert.ok(history.includes("next task"));
      assert.ok(request.tools?.length);
    }
    assert.equal(JSON.stringify(events).includes("private notes"), false);
    assert.equal(events.filter((event) => event.type === "compacting").length, 1);
    assert.deepEqual(events.at(-1), {
      type: "usage",
      used: 100,
      window: 8192,
      estimated: false,
      compactions: 1,
      canCompact: true,
    });
  }
});

test("aborting a stream, a failed request and a failed summary leave the last good transcript intact", async () => {
  const requests: Request[] = [];
  const waiting = Promise.withResolvers<void>();
  const { kernel, events } = await setup((body, response) => {
    requests.push(body);
    if (requests.length === 2) {
      waiting.resolve();
      return;
    }
    if (requests.length === 3 || !body.tools) {
      response.writeHead(400).end("private diagnostic");
      return;
    }
    stream(response, ["answer"]);
  });
  assert.equal(await kernel.prompt("keep this"), undefined);
  const pending = kernel.prompt("cancelled");
  await waiting.promise;
  kernel.abort();
  assert.equal(await pending, "STOPPED");
  assert.equal(await kernel.prompt("failed"), "KIPIVO_FAILED");
  assert.equal(await kernel.compact(), "KIPIVO_COMPACTION_FAILED");
  assert.equal(await kernel.prompt("continue"), undefined);
  assert.deepEqual(
    requests
      .at(-1)
      ?.messages.slice(1)
      .map((m) => (typeof m.content === "string" ? m.content : m.content[0]?.text)),
    ["keep this", "answer", "continue"],
  );
  assert.equal(JSON.stringify(events).includes("private diagnostic"), false);
});

test("compression during tool use preserves the current task and the last complete tool pair", async () => {
  const requests: Request[] = [];
  const { kernel, root, events } = await setup((body, response) => {
    requests.push(body);
    if (!body.tools) stream(response, ["earlier read"]);
    else if (requests.length === 1)
      stream(response, { name: "read", args: { path: "./large.txt" } });
    else if (requests.length === 2) stream(response, { name: "list", args: { path: "." } }, 5500);
    else stream(response, ["ok"]);
  });
  await writeFile(join(root, "large.txt"), "abc".repeat(2600));
  assert.equal(await kernel.prompt("current task"), undefined);
  assert.equal(requests.length, 4);
  assert.ok(JSON.stringify(requests[2]?.messages).includes("abcabc"));
  const prompt = requests.at(-1)!.messages;
  assert.deepEqual(
    prompt.map((m) => m.role),
    ["system", "user", "user", "assistant", "tool"],
  );
  assert.ok(JSON.stringify(prompt[1]).includes("earlier read"));
  assert.ok(JSON.stringify(prompt[2]).includes("current task"));
  assert.equal(prompt.at(-1)?.content, "large.txt");
  assert.equal(JSON.stringify(events).includes("earlier read"), false);
});

test("a runaway tool loop stops at the request limit and rolls back only the failed turn", async () => {
  let requests = 0;
  let recovery: Request | undefined;
  const { kernel } = await setup((body, response) => {
    if (++requests <= 32) stream(response, { name: "list", args: { path: "." } });
    else {
      recovery = body;
      stream(response, ["ok"]);
    }
  });
  assert.equal(await kernel.prompt("loop"), "KIPIVO_LIMIT");
  assert.equal(requests, 32);
  assert.equal(await kernel.prompt("retry"), undefined);
  assert.deepEqual(
    recovery?.messages.map((m) => m.role),
    ["system", "user"],
  );
});

test("an ambiguous edit leaves the file intact and marks the timeline step as failed", async () => {
  let count = 0;
  const { kernel, root, events } = await setup((_body, response) => {
    if (++count === 1)
      stream(response, {
        name: "edit",
        args: { path: "example.txt", before: "same", after: "other" },
      });
    else stream(response, ["Please clarify."]);
  }, true);
  const file = join(root, "example.txt");
  await writeFile(file, "same\nsame");
  assert.equal(await kernel.prompt("edit the matching text"), undefined);
  assert.equal(await readFile(file, "utf8"), "same\nsame");
  assert.deepEqual(
    events.filter((event) => event.type === "step"),
    [
      { type: "step", sequence: 1, kind: "edit", status: "running" },
      { type: "step", sequence: 1, kind: "edit", status: "failed" },
    ],
  );
});
