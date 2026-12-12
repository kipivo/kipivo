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
    bots: { list: () => [{ id: "bot", workspaceId: "ws" }], create: invoke, ask: invoke },
    botLibrary: {
      templates: () => [
        { id: "reviewer", name: "Reviewer", avatar: "R", instructions: "Check tests" },
      ],
      disable: invoke,
      remove: invoke,
      editThread: invoke,
      saveMemory: invoke,
      decideMemory: invoke,
    },
  } as unknown as CoreRpcClient;
  const command = (args: string[], remote = false) =>
    runBots(client, [...args, "--bot", "bot"], remote, () => {});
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
  await runBots(client, ["create", "--template", "reviewer"], false, () => {});
  assert.equal((calls[0] as { instructions: string }).instructions, "Check tests");
  await command(["ask", "--message", "hello"]);
  await command(["ask", "--message", "hello", "--smart-search"]);
  assert.deepEqual(
    calls.slice(1).map((input) => (input as { smartSearch: boolean }).smartSearch),
    [false, true],
  );
  await assert.rejects(command(["ask", "--message", "hello", "--smart-search", "--no-projects"]));
});
