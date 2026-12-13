import test from "node:test";
import assert from "node:assert/strict";
import type { CoreRpcClient } from "@kipivo/client";
import { runBots } from "./bots.js";

function fixture() {
  const calls: unknown[] = [];
  const invoke = (value: unknown) => {
    calls.push(value);
    return value;
  };
  const client = {
    bots: {
      list: () => [{ id: "bot", workspaceId: "ws" }],
      create: invoke,
      ask: invoke,
      remember: invoke,
    },
    botLibrary: {
      templates: () => [
        { id: "reviewer", name: "Reviewer", avatar: "R", instructions: "Check tests" },
      ],
      disable: invoke,
      remove: invoke,
      editThread: invoke,
      saveMemory: invoke,
      decideMemory: invoke,
      memories: invoke,
      memorySource: invoke,
      memoryPreview: invoke,
    },
  } as unknown as CoreRpcClient;
  const command = (args: string[], remote = false) =>
    runBots(client, [...args, "--bot", "bot"], { remote, print: () => {} });
  return { calls, command, client };
}

test("CLI library commands require host authority and explicit destructive confirmation", async () => {
  const { calls, command } = fixture();
  await assert.rejects(command(["disable"]), /confirm/);
  await assert.rejects(command(["delete"]), /confirm/);
  await assert.rejects(command(["delete", "--confirm", "--workspace", "ws"], true), /host/);
  await assert.rejects(command(["thread", "--pin", "--unpin", "--thread", "abc"]));
  await assert.rejects(command(["memory", "save", "--id", "memo", "--text", "edited"]), /scope/);
  assert.equal(calls.length, 0);
  await command(["disable", "--confirm"]);
  await command(["memory", "accept", "--turn", "turn"]);
  await command(["thread", "--archive", "--thread", "abc"]);
  assert.deepEqual(calls.slice(0, 2), [
    { workspaceId: "ws", botId: "bot", confirm: true },
    { workspaceId: "ws", botId: "bot", turnId: "turn", accept: true },
  ]);
  assert.equal((calls[2] as { archived: boolean }).archived, true);
});

test("CLI Bot templates and smart search require explicit selection", async () => {
  const { calls, command, client } = fixture();
  await runBots(client, ["create", "--template", "reviewer"], { remote: false, print: () => {} });
  assert.equal((calls[0] as { instructions: string }).instructions, "Check tests");
  await command(["ask", "--message", "hello"]);
  await command(["ask", "--message", "hello", "--smart-search"]);
  assert.deepEqual(
    calls.slice(1).map((input) => (input as { smartSearch: boolean }).smartSearch),
    [false, true],
  );
  await assert.rejects(command(["ask", "--message", "hello", "--smart-search", "--no-projects"]));
});

test("CLI validates scoped memory operations and requires an explicit versioned replacement", async () => {
  const { calls, command } = fixture();
  const scope = { workspaceId: "ws", botId: "bot" };
  const save = [
    "memory",
    "save",
    "--project",
    "p",
    "--text",
    "Use pnpm",
    "--key",
    "manager",
    "--replace",
    "memo",
  ];
  await assert.rejects(command(save), /confirm/);
  await assert.rejects(command([...save, "--confirm"]), /version/);
  await assert.rejects(command([...save, "--confirm", "--version", "-1"]), /version/);
  await assert.rejects(command(["memory", "list", "--project", "p", "--global"]), /project/);
  assert.equal(calls.length, 0);
  await command([...save, "--version", "2", "--confirm"]);
  assert.deepEqual((calls[0] as { replace: unknown }).replace, {
    id: "memo",
    version: 2,
    confirm: true,
  });
  await command(["memory", "list", "--global", "--source", "chat", "--search", "manager"]);
  await command(["memory", "preview", "--project", "p", "--project", "q", "--search", "manager"]);
  await command(["memory", "source", "--id", "memo"]);
  assert.deepEqual(calls.slice(1), [
    { ...scope, projectId: null, query: "manager", source: "chat" },
    { ...scope, projectIds: ["p", "q"], query: "manager" },
    { ...scope, id: "memo" },
  ]);
});

test("Bot argument parsing distinguishes an empty memory from an absent value and keeps remote scope explicit", async () => {
  const { calls, command } = fixture();
  await assert.rejects(command(["remember", "--memory"]), /Missing value/);
  await assert.rejects(command(["remember", "--memory", ""], true), /workspace/);
  await assert.rejects(command(["plans", "list", "--workspace", ""]), /Missing value/);
  await assert.rejects(command(["jobs", "list", "--workspace", ""]), /Missing value/);
  await command(["remember", "--memory", ""]);
  assert.deepEqual(calls, [{ workspaceId: "ws", botId: "bot", memory: "" }]);
});
