import assert from "node:assert/strict";
import test from "node:test";
import type { CoreRpcClient } from "@kipivo/client";
import { runBots } from "./bots.js";

test("knowledge commands require confirmation, unambiguous citations and explicitly scoped shares", async () => {
  const client = {
    botKnowledge: {
      share: (arg: unknown) => arg,
      sharedSearch: (arg: unknown) => arg,
      addNote: (arg: unknown) => arg,
      search: (arg: unknown) => arg,
    },
  } as unknown as CoreRpcClient;
  const run = async (action: string, ...args: string[]) => {
    let result: unknown;
    await runBots(client, ["knowledge", action, "--workspace", "w", "--bot", "b", ...args], {
      remote: false,
      print: (value) => {
        result = value;
      },
    });
    return result;
  };
  const params = ["--project", "p", "--job", "j", "--recipient", "member"];
  await assert.rejects(run("share", ...params), /confirm/);
  await assert.rejects(run("share", ...params, "--confirm"), /revision/);
  assert.deepEqual(await run("share", ...params, "--revision", "r", "--confirm"), {
    workspaceId: "w",
    botId: "b",
    projectId: "p",
    jobId: "j",
    recipientId: "member",
    revision: "r",
    confirm: true,
  });
  await assert.rejects(run("note", "--project", "p", "--path", "app.ts", "--confirm"), /line/);
  await assert.rejects(run("search", "--id", "grant", "--query", "test"), /shared-search/);
  await assert.rejects(
    run("shared-search", "--id", "grant", "--query", "test", "--project", "p"),
    /project/,
  );
  assert.deepEqual(
    await run("shared-search", "--id", "grant", "--mode", "semantic", "--query", "test"),
    {
      workspaceId: "w",
      botId: "b",
      id: "grant",
      mode: "semantic",
      query: "test",
    },
  );
});
