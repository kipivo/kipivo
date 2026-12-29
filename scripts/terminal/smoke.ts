import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { withFixture, requireCheck, respond, type ChatRequest } from "./fixture.js";

export async function smokeTerminal(exe: string) {
  const file = "attached note.md";
  const requests: ChatRequest[] = [];
  await withFixture(
    exe,
    (data, res) => {
      requests.push(data);
      if (requests.length === 1) {
        const args = JSON.stringify({ path: file, text: "updated" });
        respond(res, {
          tool_calls: [{ index: 0, id: "edit", function: { name: "write_file", arguments: args } }],
        });
      } else {
        // The fourth request deliberately ends mid-stream. The next turn
        // must retain the last successful exchange and omit the failed one.
        respond(res, { content: "reply-" + requests.length }, requests.length !== 4);
      }
    },
    async ({ cwd, profile, run, add, serve }) => {
      await writeFile(join(cwd, file), "original");
      const saved = await add("fixture", "synthetic-pipe-value\r\n");
      requireCheck(
        !(saved.stdout + saved.stderr).includes("synthetic-pipe-value"),
        "private provider save",
      );
      const provider: { id: string } = JSON.parse(saved.stdout);
      const keyless: { hasKey: boolean } = JSON.parse((await add("unused")).stdout);
      requireCheck(keyless.hasKey === false, "keyless provider ignores the environment");
      const list = (await run(["provider", "list"])).stdout;
      requireCheck(
        list.includes(provider.id) &&
          !list.includes('"apiKey"') &&
          !list.includes("synthetic-pipe-value"),
        "provider list",
      );
      await run(["config", "set", "--default-source", provider.id, "--theme", "dark"]);
      const ask = await run(["ask", "--write", "--attach", file, "update"], "piped text");
      const undo = /kipivo undo (undo-\d+)/.exec(ask.stderr)?.[1];
      const input = requests[0]?.messages.at(-1)?.content;
      requireCheck(
        input?.includes("piped text") && input.includes("original"),
        "stdin and attachments",
      );
      requireCheck(ask.stdout === "reply-2" && undo, "tool result and undo receipt");
      requireCheck((await readFile(join(cwd, file), "utf8")) === "updated", "headless write");
      await serve(async (port) => {
        await run(["health", "--port", port]);
        await run(["rpc", "--port", port, "hello"]);
        await run(["settings", "--port", port]);
        await run(["routines", "--port", port, "list"]);
        const updated: { theme: string; locale: string } = JSON.parse(
          (await run(["config", "--port", port, "set", "--locale", "zh-CN"])).stdout,
        );
        requireCheck(
          updated.theme === "dark" && updated.locale === "zh-CN",
          "remote settings patch",
        );
        await run(["undo", undo, "--port", port]);
        requireCheck((await readFile(join(cwd, file), "utf8")) === "original", "remote undo");
        const repl = await run(
          ["repl", "--port", port],
          "one\nfailed\ntwo\n/clear\nthree\n/exit\n",
        );
        requireCheck(repl.stdout.includes("reply-6") && requests.length === 6, "REPL recovery");
        const next = requests[4]?.messages;
        requireCheck(
          next?.length === 4 && next[2]?.content === "reply-3" && next[3]?.content === "two",
          "successful history only",
        );
        requireCheck(requests[5]?.messages.length === 2, "REPL clear");
        requireCheck(
          requests.slice(2).every((r) => r.tools.every((t) => t.function.name !== "write_file")),
          "read-only tools",
        );
        await add("alternate", "synthetic-alternate-value\n");
        for (const transport of [[], ["--port", port]]) {
          const offset = requests.length;
          await run(
            ["repl", "--write", ...transport],
            "one\n/model missing\ntwo\n/model alternate\nthree\nfour\n/model fixture\nfive\n/exit\n",
          );
          const turns = requests.slice(offset);
          const writes = (r: ChatRequest) => r.tools.some((t) => t.function.name === "write_file");
          requireCheck(
            turns.length === 5 &&
              turns[1]?.model === "fixture" &&
              turns[1].messages[1]?.content === "one" &&
              writes(turns[1]),
            "failed model selection preserves conversation and permissions",
          );
          requireCheck(
            turns[2]?.model === "alternate" &&
              turns[2].messages.length === 2 &&
              turns[3]?.model === "alternate" &&
              turns[3].messages[1]?.content === "three" &&
              turns[4]?.model === "fixture" &&
              turns[4].messages.length === 2 &&
              !turns.slice(2).some(writes),
            "switching models starts a fresh read-only conversation",
          );
        }
        const tasks = ["tasks", "--port", port, "--data-dir", profile];
        const create = [
          ...tasks,
          "create",
          "--title",
          "fixture",
          "--prompt",
          "test",
          "--request-id",
          "same",
        ];
        const first = (await run(create)).stdout;
        requireCheck(first === (await run(create)).stdout, "task idempotency");
        const { task }: { task: { id: string; revision: number } } = JSON.parse(first);
        await run([...tasks, "cancel", task.id, "--expected-revision", String(task.revision)]);
        const cleared: { cleared: number } = JSON.parse(
          (await run([...tasks, "clear-completed"])).stdout,
        );
        requireCheck(cleared.cleared === 1, "task cleanup");

        const routines = ["routines", "--port", port, "--data-dir", profile];
        const preview: { nextRuns: number[] } = JSON.parse(
          (await run([...routines, "preview", "--schedule", "daily 09:15", "--count", "3"])).stdout,
        );
        requireCheck(preview.nextRuns.length === 3, "routine preview");
        const routine: { id: string; enabled: boolean; nextRunAt: number } = JSON.parse(
          (
            await run([
              ...routines,
              "create",
              "--title",
              "smoke routine",
              "--prompt",
              "Reply OK.",
              "--schedule",
              "daily 09:15",
              "--timezone",
              "UTC",
            ])
          ).stdout,
        );
        requireCheck(routine.enabled && routine.nextRunAt > 0, "routine create");
        const paused: { enabled: boolean } = JSON.parse(
          (await run([...routines, "pause", routine.id])).stdout,
        );
        requireCheck(!paused.enabled, "routine pause");
        const resumed: { enabled: boolean; nextRunAt: number } = JSON.parse(
          (await run([...routines, "resume", routine.id])).stdout,
        );
        requireCheck(resumed.enabled && resumed.nextRunAt > 0, "routine resume");
        const triggered: { task: { id: string } } = JSON.parse(
          (await run([...routines, "run", routine.id])).stdout,
        );
        let finished = false;
        for (let i = 0; i < 40; i++) {
          const list: { tasks: { id: string; status: string }[] } = JSON.parse(
            (await run([...tasks, "list"])).stdout,
          );
          if (list.tasks.some((t) => t.id === triggered.task.id && t.status === "completed")) {
            finished = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        requireCheck(finished, "routine execution via Rust scheduler");
        const runs: { runs: { id: string; status: string }[] } = JSON.parse(
          (await run([...routines, "runs", routine.id])).stdout,
        );
        requireCheck(
          runs.runs.some((r) => r.id === triggered.task.id && r.status === "completed"),
          "routine runs history",
        );
        await run([...tasks, "clear-completed"]);
        await run([...routines, "delete", routine.id]);
      });
      const history: { chats: unknown[] } = JSON.parse((await run(["history", "list"])).stdout);
      requireCheck(history.chats.length === 0, "ephemeral CLI conversations");
      await run(["provider", "remove", provider.id]);
      requireCheck(
        !(await run(["provider", "list"])).stdout.includes(provider.id),
        "provider removal",
      );
    },
  );
}
