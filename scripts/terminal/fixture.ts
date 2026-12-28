// Exercise the actual executable from a disposable profile. No provider key,
// user project or live model is required by the release pipeline.
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

type Output = { stdout: string; stderr: string };
type Run = (args: string[], input?: string) => Promise<Output>;
export type ChatRequest = {
  model: string;
  messages: { role: string; content: string }[];
  tools: { function: { name: string } }[];
};

export function requireCheck(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error("CLI smoke failed at " + message);
}

export function respond(res: ServerResponse, delta: object, complete = true) {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.write("data: " + JSON.stringify({ choices: [{ delta }] }) + "\n\n");
  res.end(complete ? "data: [DONE]\n\n" : "");
}

async function withCore(
  exe: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  exercise: (port: string, pid: number) => Promise<void>,
) {
  const args = ["serve", "--ready-stdout", "--exit-on-stdin-eof"];
  const child = spawn(exe, args, { cwd, env, stdio: "pipe", windowsHide: true });
  const closed = once(child, "close").then(([code]) => code as number | null);
  const lines = createInterface({ input: child.stdout });
  child.stderr.resume();
  try {
    const line = await Promise.race([
      once(lines, "line", { signal: AbortSignal.timeout(15_000) }).then(([value]) => String(value)),
      closed.then(() => {
        throw new Error("CLI server exited before readiness");
      }),
    ]);
    const ready: { ready: boolean; port: number } = JSON.parse(line);
    requireCheck(ready.ready && ready.port > 0, "server readiness");
    requireCheck(child.pid, "server process");
    await exercise(String(ready.port), child.pid);
  } finally {
    lines.close();
    child.stdin.end();
    const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
    try {
      requireCheck((await closed) === 0, "parent EOF shutdown");
    } finally {
      clearTimeout(timer);
    }
  }
}

type Fixture = {
  cwd: string;
  profile: string;
  env: NodeJS.ProcessEnv;
  run: Run;
  add: (model: string, key?: string) => Promise<Output>;
  serve: (exercise: (port: string, pid: number) => Promise<void>) => Promise<void>;
};

export async function withFixture(
  exe: string,
  reply: (data: ChatRequest, res: ServerResponse, size: number) => void,
  exercise: (fixture: Fixture) => Promise<void>,
) {
  const dir = await mkdtemp(join(tmpdir(), "kipivo cli smoke-"));
  const cwd = join(dir, "project with spaces");
  const profile = join(dir, "profile");
  const env = {
    ...process.env,
    KIPIVO_API_KEY: "unrelated-fixture-value",
    KIPIVO_DATA_DIR: profile,
    NO_PROXY: "127.0.0.1",
    no_proxy: "127.0.0.1",
  };
  const modelKeys = new Map<string, string>();
  let failed = false;
  const server = createServer(async (req, res) => {
    try {
      let body = "";
      req.setEncoding("utf8");
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 1024 * 1024) throw new Error("oversized fixture request");
      }
      const data: ChatRequest = JSON.parse(body);
      const key = modelKeys.get(data.model);
      if (
        req.url !== "/v1/chat/completions" ||
        !key ||
        req.headers.authorization !== "Bearer " + key
      ) {
        throw new Error("unexpected fixture request");
      }
      reply(data, res, Buffer.byteLength(body));
    } catch {
      failed = true;
      res.writeHead(400).end();
    }
  });
  const run: Run = (args, input = "") =>
    new Promise((resolve, reject) => {
      const child = execFile(
        exe,
        args,
        { cwd, env, timeout: 20_000, windowsHide: true },
        (err, stdout, stderr) => {
          if (err)
            reject(
              new Error("CLI smoke command failed at " + args[0] + " (exit " + err.code + ")"),
            );
          else resolve({ stdout: stdout.trim(), stderr });
        },
      );
      child.stdin?.on("error", reject);
      child.stdin?.end(input);
    });
  try {
    await mkdir(cwd);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    requireCheck(address && typeof address === "object", "fixture listener");
    const add = async (model: string, key?: string) => {
      const saved = await run(
        [
          "provider",
          "add",
          "--name",
          model,
          "--model",
          model,
          "--base-url",
          "http://127.0.0.1:" + address.port + "/v1",
          "--context-window",
          "2000000",
          ...(key ? ["--api-key-stdin"] : []),
        ],
        key,
      );
      if (key) modelKeys.set(model, key.trim());
      return saved;
    };
    await exercise({ cwd, env, profile, run, add, serve: (test) => withCore(exe, cwd, env, test) });
    requireCheck(!failed, "loopback model request");
  } finally {
    if (server.listening) {
      const closed = once(server, "close");
      server.close();
      server.closeAllConnections();
      await closed;
    }
    await rm(dir, { recursive: true, force: true });
  }
}
