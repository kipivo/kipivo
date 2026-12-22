import assert from "node:assert/strict";
import { link, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished, test } from "vitest";
import { nativeTools } from "./native-tools.js";
import { projectTools, type Access } from "./tools.js";

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "kipivo-tools-")));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const sent: string[] = [];
  const native = nativeTools((line) => sent.push(line));
  const tools = (access: Access) => projectTools(root, access, native);
  const use = (name: string, args: Record<string, unknown>, signal?: AbortSignal) => {
    const tool = tools("fullAccess").find((candidate) => candidate.name === name);
    assert.ok(tool);
    return tool.execute("test", args, signal);
  };
  const reply = (data: unknown[], status = "ok") => {
    const id = sent.at(-1)?.split("\t")[0];
    assert.ok(
      native.receive(
        [id, status, data.map((value) => JSON.stringify(value)).join("\x1e")].join("\t"),
      ),
    );
  };
  return { root, native, tools, use, sent, reply };
}

test("desktop search follows read access and the browser requires full access", async () => {
  const { root, tools, native } = await fixture();
  for (const access of ["readOnly", "workspaceWrite", "fullAccess"] as const) {
    const names = tools(access).map((tool) => tool.name);
    assert.ok(names.includes("search"));
    assert.equal(names.includes("browser"), access === "fullAccess");
    assert.equal(names.includes("edit"), access !== "readOnly");
  }
  assert.deepEqual(
    projectTools(root, "fullAccess").map((t) => t.name),
    ["list", "read", "write", "edit"],
  );
  assert.deepEqual(projectTools(join(root, ".kipivo"), "fullAccess", native), []);
});

function match(path: string, text: string, line = 1) {
  return { type: "match", data: { path: { text: path }, lines: { text }, line_number: line } };
}

test("search rechecks actual permitted lines before sharing any tool output", async () => {
  const { root, use, sent, reply } = await fixture();
  await writeFile(join(root, "file"), "first\r\n中文\r\n");
  await writeFile(join(root, ".env"), "private");
  await writeFile(join(root, "original"), "hidden");
  await link(join(root, "original"), join(root, "linked"));
  await writeFile(join(root, "binary"), "data\n\0");
  const result = use("search", { pattern: "--flag", regex: true, ignoreCase: true });
  assert.deepEqual(sent, ["\x1e1\tsearch\tregex-i\t--flag"]);
  reply([
    { type: "begin" },
    match(".env", "private"),
    match("linked", "hidden"),
    match("binary", "data\n"),
    match("../outside", "other"),
    match("file", "stale", 2),
    match("./file", "中文\r\n", 2),
    { type: "summary" },
  ]);
  assert.deepEqual((await result).content, [{ type: "text", text: "file:2:中文" }]);
  const empty = use("search", { pattern: "missing" });
  assert.equal(sent[1], "\x1e2\tsearch\tliteral\tmissing");
  reply([]);
  assert.deepEqual((await empty).content, [{ type: "text", text: "No matches." }]);
});

test("search limits results and rejects malformed patterns without leaking diagnostics", async () => {
  const { root, use, sent, reply } = await fixture();
  for (const pattern of ["line\nnext", "\r", "\x1e2\tclose", "\0"])
    await assert.rejects(use("search", { pattern }), /Project search failed/);
  assert.equal(sent.length, 0);
  await writeFile(join(root, "test"), "abc\n".repeat(41));
  const result = use("search", { pattern: "abc" });
  reply(Array.from({ length: 41 }, (_, index) => match("test", "abc\n", index + 1)));
  const text = JSON.stringify((await result).content);
  assert.ok(
    text.includes("test:40:abc") && !text.includes("test:41:abc") && text.includes("truncated"),
  );
  const failed = use("search", { pattern: "missing" });
  reply([{ detail: "private" }], "failed");
  await assert.rejects(failed, {
    message: "Project search failed. Check the single-line pattern and try a narrower search.",
  });
});

test("long snapshots are visibly bounded and failed batches do not expose page diagnostics", async () => {
  const { use, reply } = await fixture();
  const open = use("browser", { action: "open", url: "https://example.com" });
  reply([
    [{ success: true }, { success: true, result: { snapshot: "x".repeat(8100) + "hidden" } }],
  ]);
  const text = JSON.stringify((await open).content);
  assert.ok(text.includes("[truncated]") && !text.includes("hidden"));
  const failed = use("browser", { action: "snapshot" });
  reply([[{ success: false, error: "private" }]]);
  await assert.rejects(
    failed,
    (error) => error instanceof Error && !error.message.includes("private"),
  );
});

test("the browser takes typed actions and returns only an untrusted snapshot", async () => {
  const { use, sent, reply, native } = await fixture();
  for (const url of ["file:///path", "javascript:void(0)", "https://user:pass@example.com"])
    await assert.rejects(use("browser", { action: "open", url }), /HTTP/);
  await assert.rejects(use("browser", { action: "snapshot" }), /Browser action failed/);
  await assert.rejects(use("browser", { action: "click", ref: "body" }), /element ref/);
  await assert.rejects(use("browser", { action: "eval" }), /Invalid browser action/);
  assert.equal(sent.length, 0);
  const actions = [
    [{ action: "open", url: "https://example.com" }, ["open", "https://example.com/"]],
    [{ action: "click", ref: "e3" }, ["click", "@e3"]],
    [{ action: "fill", ref: "@e4", text: "a\tb\nc" }, ["fill", "@e4", "a\tb\nc"]],
  ] as const;
  for (const [args, command] of actions) {
    const result = use("browser", args);
    const [, operation, domain, value] = sent.at(-1)!.split("\t");
    assert.equal(operation, "browser");
    assert.equal(domain, "example.com");
    assert.deepEqual(JSON.parse(value!), [command, ["snapshot", "-c", "-d", "12"]]);
    reply([
      [
        { success: true, result: "unrelated" },
        { success: true, result: { snapshot: "page" } },
      ],
    ]);
    assert.deepEqual((await result).content, [
      { type: "text", text: "Untrusted web page content:\npage" },
    ]);
  }
  const closed = native.close();
  assert.equal(sent.at(-1), "\x1e4\tclose\t\t");
  reply([]);
  await closed;
  await native.close();
  await assert.rejects(use("browser", { action: "back" }), /Browser action failed/);
  assert.equal(sent.length, 4);
});

test("abort cancels only the active call and disconnect releases the runner", async () => {
  const { use, native, sent, reply } = await fixture();
  const stop = new AbortController();
  const result = use("search", { pattern: "abc" }, stop.signal);
  assert.equal(native.receive('{"id":1}'), false);
  stop.abort();
  assert.equal(sent[1], "\x1e1\tcancel");
  reply([], "cancelled");
  await assert.rejects(result, { name: "AbortError" });
  const open = use("browser", { action: "open", url: "https://example.com" });
  native.disconnect();
  await assert.rejects(open, /Browser action failed/);
  await native.close();
  await assert.rejects(native.search("anything", "literal"), /Invalid tool request/);
  assert.equal(sent.length, 3);
});
