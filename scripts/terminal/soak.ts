// Black-box regression for both REPL transports. The fixture retains indices
// only, so the test runner's own history stays bounded as the run gets longer.
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { type ChatRequest, requireCheck, respond, withFixture } from "./fixture.js";

export function parseTurns(value: string | undefined) {
  if (value === undefined) return 0;
  const count = Number(value);
  if (!/^\d+$/.test(value) || count < 40 || count > 10000) {
    throw new Error("--turns must be an integer from 40 to 10000");
  }
  return count;
}

const padding = "x".repeat(32 * 1024);
const answer = (index: number) => "answer-" + index + ":" + padding;

// Fifteen complete replies plus a system instruction fit in 512 KiB.
// A sixteenth must evict the oldest pair. Never keep a failed question.
export function matchesHistory(
  messages: ChatRequest["messages"],
  index: number,
  previous: number[],
) {
  return (
    messages.length === previous.length * 2 + 2 &&
    messages[0]?.role === "system" &&
    messages.at(-1)?.role === "user" &&
    messages.at(-1)?.content === "turn-" + index &&
    previous.every((id, i) => {
      const question = messages[i * 2 + 1];
      const reply = messages[i * 2 + 2];
      return (
        question?.role === "user" &&
        question.content === "turn-" + id &&
        reply?.role === "assistant" &&
        reply.content === answer(id)
      );
    })
  );
}

// RSS is diagnostic. Memory allocators and sampling tools vary by platform.
// Minimal Linux release images include procfs but may have no ps executable.
function rssKiB(pid: number) {
  if (pid <= 0 || process.platform === "win32") return;
  try {
    const kib = Number(
      process.platform === "linux"
        ? /^VmRSS:\s+(\d+) kB$/m.exec(readFileSync("/proc/" + pid + "/status", "utf8"))?.[1]
        : execFileSync("ps", ["-o", "rss=", "-p", String(pid)], {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
            timeout: 2000,
          }),
    );
    if (Number.isFinite(kib) && kib > 0) return kib;
  } catch {
    return;
  }
}

export async function soakTerminal(exe: string, turns: number) {
  const clearAt = Math.floor(turns / 2);
  const questions =
    Array.from(
      { length: turns },
      (_, index) => (index === clearAt ? "/clear\n" : "") + "turn-" + index + "\n",
    ).join("") + "/exit\n";
  for (const transport of ["local", "websocket"]) {
    const previous: number[] = [];
    const samples: { turn: number; client?: number; server?: number }[] = [];
    let requests = 0;
    let maxBytes = 0;
    let mismatch: number | undefined;
    let clientPid = 0;
    let serverPid: number | undefined;
    await withFixture(
      exe,
      ({ messages }, response, size) => {
        const index = requests++;
        if (index === clearAt) previous.length = 0;
        if (!matchesHistory(messages, index, previous)) mismatch ??= index;
        maxBytes = Math.max(maxBytes, size);
        if (index % Math.ceil(turns / 20) === 0 || index === turns - 1) {
          const client = rssKiB(clientPid);
          const server = serverPid ? rssKiB(serverPid) : undefined;
          if (client || server) samples.push({ turn: index + 1, client, server });
        }
        const complete = index % 39 !== 13;
        if (complete) {
          previous.push(index);
          if (previous.length > 15) previous.shift();
        }
        respond(response, { content: answer(index) }, complete);
      },
      async ({ cwd, env, add, serve }) => {
        await add("fixture", "synthetic-pipe-value\n");
        async function exercise(port?: string, pid?: number) {
          serverPid = pid;
          const repl = spawn(exe, ["repl", ...(port ? ["--port", port] : [])], {
            cwd,
            env,
            stdio: ["pipe", "ignore", "ignore"],
            windowsHide: true,
            timeout: Math.max(60_000, turns * 150),
            killSignal: "SIGKILL",
          });
          const closed = once(repl, "close");
          clientPid = repl.pid ?? 0;
          let inputFailed = false;
          repl.stdin.on("error", () => {
            inputFailed = true;
          });
          repl.stdin.end(questions);
          const [code] = await closed;
          requireCheck(code === 0 && !inputFailed, transport + " REPL exit");
        }
        if (transport === "local") await exercise();
        else await serve(exercise);
      },
    );
    requireCheck(mismatch === undefined, transport + " history at request " + (mismatch ?? 0));
    requireCheck(requests === turns, transport + " request count");
    requireCheck(maxBytes <= 512 * 1024, transport + " fixture request size");
    console.log(JSON.stringify({ transport, turns, maxRequestBytes: maxBytes, rssKiB: samples }));
  }
}
