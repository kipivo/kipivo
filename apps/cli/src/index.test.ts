import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createServer, type RequestListener } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { onTestFinished, test } from "vitest";

const entry = fileURLToPath(new URL("../scripts/dev.mjs", import.meta.url));
const local = ["models", "add", "--name", "Example", "--model", "sample", "--base-url"];
const ask = ["chat", "--project", "project"];

async function workspace() {
  const home = await mkdtemp(join(tmpdir(), "kipivo-cli-"));
  onTestFinished(() => rm(home, { recursive: true, force: true }));
  const project = join(home, "project");
  await mkdir(project);
  function start(args: string[], input = "", interactive = false) {
    // Exercise the same readline loop on CI without requiring a system PTY.
    const flags = interactive ? ["--import=data:text/javascript,process.stdin.isTTY=true"] : [];
    const child = spawn(process.execPath, [...flags, entry, ...args], {
      cwd: home,
      env: {
        HOME: home,
        USERPROFILE: home,
        OPENAI_LOG: "debug",
        OPENAI_API_KEY: "other",
        OPENAI_PROJECT_ID: "ambient",
        OPENAI_ORG_ID: "ambient",
        OPENAI_CUSTOM_HEADERS: "X-Example: ambient",
      },
    });
    onTestFinished(() => {
      child.kill();
    });
    let out = "";
    let err = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      out += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk) => {
      err += chunk;
    });
    const result = once(child, "close").then(([code]) => ({ out, err, code }));
    child.stdin.end(input);
    return { child, result };
  }
  return {
    start,
    project,
    home,
    run: (args: string[], input?: string) => start(args, input).result,
  };
}

async function serve(handle: RequestListener) {
  const server = createServer(handle);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(() => {
    server.close();
    server.closeAllConnections();
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return "http://127.0.0.1:" + address.port + "/v1";
}

test("local connections have distinct profiles, hide keys and require an ID to remove", async () => {
  const { run, home, start } = await workspace();
  const interactive = start(
    [...local, "https://model.invalid/v1", "--key-stdin"],
    "fixture-key",
    true,
  );
  assert.equal((await interactive.result).code, 2);
  const saved = await run([...local, "https://model.invalid/v1", "--key-stdin"], "fixture-key\n");
  assert.equal(saved.code, 0);
  assert.match(saved.out, /^Saved [a-f0-9-]{36}\n$/);
  const id = saved.out.trim().split(" ")[1]!;
  assert.deepEqual(await run(["models"]), {
    code: 0,
    out: "*\t" + id + "\tExample\tsample\n",
    err: "",
  });
  assert.match((await run(["models", "--profile", "prod"])).out, /No models/);
  assert.deepEqual(await readdir(join(home, ".kipivo-dev")), ["providers.json"]);
  assert.notEqual((await run(["models", "remove", "--id", "sample"])).code, 0);
  assert.equal((await run(["models", "remove", "--id", id])).code, 0);
  assert.match((await run(["models"])).out, /No models/);
}, 15000);

test("interactive chat keeps turns, reports usage, compacts and starts fresh without saving history", async () => {
  const { run, start, home } = await workspace();
  const turns: string[] = [];
  const url = await serve(async (request, response) => {
    let raw = "";
    for await (const chunk of request.setEncoding("utf8")) raw += chunk;
    const body = JSON.parse(raw);
    turns.push(JSON.stringify(body.messages));
    const content = body.tools ? "answer-" + turns.length : "conversation-notes";
    const choices = [{ index: 0, delta: { role: "assistant", content }, finish_reason: "stop" }];
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end("data: " + JSON.stringify({ choices, model: "sample" }) + "\n\ndata: [DONE]\n\n");
  });
  await run([...local, url]);
  const lines = [
    "/usage",
    "first",
    "next",
    "/compact",
    "/usage",
    "after",
    "/new",
    "fresh",
    "/exit",
    "unused",
  ];
  const result = await start(ask, lines.join("\n") + "\n", true).result;
  assert.equal(result.code, 0);
  assert.equal(result.out, "answer-1\nanswer-2\nanswer-4\nanswer-5\n");
  assert.match(result.err, /No completed turns/);
  assert.match(result.err, /1 compaction/);
  assert.equal(turns.length, 5);
  assert.ok(turns[1]?.includes("answer-1"));
  assert.ok(turns[2]?.includes("answer-2"));
  assert.ok(turns[3]?.includes("conversation-notes") && !turns[3]?.includes("answer-1"));
  assert.ok(!turns[4]?.includes("conversation-notes") && !turns[4]?.includes("answer-4"));
  assert.deepEqual(await readdir(join(home, ".kipivo-dev")), ["providers.json"]);
}, 15000);

test("rejects unsafe or ambiguous invocations before contacting a provider", async () => {
  const { run } = await workspace();
  let requests = 0;
  const url = await serve((_request, response) => {
    requests++;
    response.writeHead(400).end();
  });
  for (const args of [
    [...local, url, "--api-key", "private-argument"],
    [...local, url, "--profile", "prod", "--profile", "dev"],
    [...local, url, "--key-stdin"],
    [...ask, "--profile", "other"],
    ["chat", "private-argument"],
    ["chat"],
  ]) {
    const result = await run(args);
    assert.equal(result.code, 2);
    assert.equal(result.out, "");
    assert.ok(!result.err.includes("private-argument"));
  }
  for (let i = 0; i < 2; i++) assert.equal((await run([...local, url])).code, 0);
  assert.equal((await run([...ask, "--model", "Example"], "example")).code, 2);
  assert.equal((await run([...ask, "--model", "unknown"], "example")).code, 2);
  assert.equal((await run(["chat", "--project", "missing"], "example")).code, 1);
  assert.equal((await run(ask, "x".repeat(16001))).code, 2);
  assert.equal((await run(ask)).code, 2);
  assert.equal(requests, 0);
}, 30000);

test("piped chat uses the selected model, only read tools and just the final reply on stdout", async () => {
  const { project, run } = await workspace();
  await writeFile(join(project, "sample.txt"), "fixture");
  let requests = 0;
  let isolated = true;
  let hasToolOutput = false;
  let hasPrompt = false;
  let tools: string[] = [];
  const url = await serve(async (request, response) => {
    let raw = "";
    for await (const chunk of request.setEncoding("utf8")) raw += chunk;
    const body = JSON.parse(raw);
    const headers = request.headers;
    isolated &&=
      body.model === "sample" &&
      headers.authorization === "Bearer fixture-key" &&
      !headers["openai-organization"] &&
      !headers["openai-project"] &&
      !headers["x-example"];
    const first = ++requests === 1;
    if (first) {
      tools = body.tools.map((tool: { function: { name: string } }) => tool.function.name);
      hasPrompt = JSON.stringify(body.messages.at(-1)).includes("one\\ntwo");
    } else {
      hasToolOutput =
        body.messages.at(-1).role === "tool" && body.messages.at(-1).content === "fixture";
    }
    response.writeHead(200, { "content-type": "text/event-stream" });
    function send(delta: object, reason: string | null = null) {
      const choices = [{ index: 0, delta, finish_reason: reason }];
      response.write("data: " + JSON.stringify({ choices, model: "sample" }) + "\n\n");
    }
    send({ role: "assistant" });
    if (first) {
      send({ content: "checking" });
      send({
        tool_calls: [
          {
            index: 0,
            id: "one",
            type: "function",
            function: { name: "read", arguments: JSON.stringify({ path: "sample.txt" }) },
          },
        ],
      });
    } else {
      send({ content: "\x1b[31mdo" });
      send({ content: "ne\x1b[0m" });
    }
    send({}, first ? "tool_calls" : "stop");
    response.end("data: [DONE]\n\n");
  });
  await run([...local, url, "--key-stdin"], "fixture-key");
  await run(["models", "add", "--model", "another", "--name", "Other", "--base-url", url]);
  const result = await run([...ask, "--model", "Example"], "one\ntwo\n");
  assert.deepEqual(result, { code: 0, out: "done\n", err: "" });
  assert.equal(requests, 2);
  assert.ok(isolated && hasToolOutput && hasPrompt);
  assert.deepEqual(tools, ["list", "read"]);
  assert.deepEqual(await readdir(project), ["sample.txt"]);
}, 15000);

test("failed provider replies do not print response bodies or questions", async () => {
  const { run } = await workspace();
  const url = await serve((_request, response) => {
    response.writeHead(400).end("private-response");
  });
  await run([...local, url]);
  const result = await run(ask, "private-question");
  assert.equal(result.code, 1);
  assert.equal(result.out, "");
  assert.match(result.err, /Model request failed/);
  assert.ok(!result.err.includes("private-"));
}, 15000);

test.skipIf(process.platform === "win32")(
  "SIGINT cancels a piped request and exits with 130",
  async () => {
    const { start, run } = await workspace();
    const request = Promise.withResolvers<void>();
    const url = await serve(() => request.resolve());
    await run([...local, url]);
    const { child, result } = start(ask, "example");
    await request.promise;
    child.kill("SIGINT");
    assert.deepEqual(await result, { out: "", err: "Stopped.\n", code: 130 });
  },
  15000,
);
