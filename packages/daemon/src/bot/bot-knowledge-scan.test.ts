import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import type { Project } from "@kipivo/protocol/domain";
import { scanKnowledge, validateKnowledge, type KnowledgeChunk } from "./bot-knowledge-scan.js";
import { readSource } from "./bot-search.js";

function setup(t: TestContext, kind: Project["kind"] = "directory") {
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kipivo-knowledge-")));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true, maxRetries: 3 }));
  const root = path.join(parent, "project");
  fs.mkdirSync(root);
  const project: Project = {
    id: "p",
    workspaceId: "w",
    name: "Test",
    kind,
    rootPath: root,
    createdAt: "now",
    updatedAt: "now",
    version: 1,
  };
  function write(file: string, content: string | Buffer) {
    const absolute = path.join(root, file);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, content);
    return absolute;
  }
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.org",
        "-c",
        "core.hooksPath=" + os.devNull,
        "-c",
        "commit.gpgSign=false",
        ...args,
      ],
      { cwd: root, encoding: "utf8" },
    ).trim();
  if (kind === "git") git("init", "-q", "-b", "main");
  return { project, root, parent, write, git };
}

function candidate({ path, line, revision, text }: KnowledgeChunk) {
  return { path, line, revision, textHash: createHash("sha256").update(text).digest("hex") };
}

test("directory chunks preserve source locations and validate content hashes in candidate order", async (t) => {
  const { project, write } = setup(t);
  const first = write("src/guide.md", "\n\n# Guide\r\nIntro\n\n\n\n\nDetails\n");
  const second = write("overview.txt", "Overview");
  const snapshot = await scanKnowledge(project);
  assert.match(snapshot.revision, /^local:[a-f0-9]{64}$/);
  assert.equal(snapshot.truncated, false);
  assert.deepEqual(await scanKnowledge(project), snapshot);
  const sorted = [...snapshot.chunks].sort((a, b) => a.line - b.line);
  assert.deepEqual(
    sorted.map((c) => [c.line, c.text]),
    [
      [1, "Overview"],
      [3, "# Guide\nIntro"],
      [9, "Details"],
    ],
  );
  const reference = sorted[1]!;
  const preview = await readSource(project, {
    projectId: project.id,
    projectName: project.name,
    ...reference,
  });
  assert.equal(preview.lines[reference.line - preview.startLine], "# Guide");
  const rows = sorted.reverse().map(candidate);
  assert.deepEqual(await validateKnowledge(project, rows), sorted);
  const one = rows[0]!;
  assert.deepEqual(
    await validateKnowledge(project, [
      { ...one, textHash: "0".repeat(64) },
      { ...one, line: 2 },
      { ...one, revision: "local:invalid" },
      { ...one, path: "../guide.md" },
      { ...one, path: "/tmp/guide.md" },
      { ...one, path: "src\\guide.md" },
    ]),
    [],
  );
  // An edit outside the selected fragment still invalidates the entire file.
  fs.appendFileSync(first, "more");
  assert.deepEqual(
    (await validateKnowledge(project, rows)).map((c) => c.text),
    ["Overview"],
  );
  assert.notEqual((await scanKnowledge(project)).revision, snapshot.revision);
  fs.unlinkSync(second);
  assert.deepEqual(await validateKnowledge(project, rows), []);
});

test("rejects binary content, private files, nested repositories and links before indexing", async (t) => {
  const { project, parent, root, write } = setup(t);
  for (const file of [
    "secret.md",
    "nested/.config/info.txt",
    "api/CREDENTIALS.ts",
    "password.txt",
    "keys/private_key.ts",
    ".env.ts",
    "node_modules/demo/index.ts",
    "dist/main.ts",
    "example.zip",
  ])
    write(file, "excluded");
  write("keys.ts", "-----BEGIN RSA PRIVATE KEY-----\nexcluded\n-----END RSA PRIVATE KEY-----");
  write("nested-repo/.git/config", "excluded");
  write("nested-repo/untagged.ts", "excluded");
  write("binary.ts", Buffer.from([65, 0, 66]));
  write("invalid.ts", Buffer.from([0xff, 0xff]));
  const outside = path.join(parent, "outside.txt");
  fs.writeFileSync(outside, "excluded");
  fs.linkSync(outside, path.join(root, "linked.txt"));
  if (process.platform !== "win32") fs.symlinkSync(outside, path.join(root, "escape.txt"));
  write(
    "safe/data.ts",
    'const API_KEY = "quoted-value";\nTOKEN=plain-value\nBearer abcdefghijklmnopqrstu\nhttps://name:private-value@host.example\npublic',
  );
  const snapshot = await scanKnowledge(project);
  assert.equal(snapshot.chunks.length, 1);
  assert.match(snapshot.chunks[0]!.text, /public/);
  assert.match(snapshot.chunks[0]!.text, /\[REDACTED\]/);
  assert.doesNotMatch(
    JSON.stringify(snapshot),
    /excluded|quoted-value|plain-value|private-value|abcdefghijklmnop/,
  );
  assert.deepEqual(
    await validateKnowledge(project, snapshot.chunks.map(candidate)),
    snapshot.chunks,
  );
});

test(
  "moving a grant or replacing a parent with a link revokes old fragments even with identical bytes",
  { skip: process.platform === "win32" },
  async (t) => {
    const { project, root, parent, write } = setup(t);
    write("nested/main.ts", "identical");
    const rows = (await scanKnowledge(project)).chunks.map(candidate);
    const nested = path.join(root, "nested");
    const outside = path.join(parent, "outside");
    fs.renameSync(nested, outside);
    fs.symlinkSync(outside, nested);
    assert.deepEqual(await validateKnowledge(project, rows), []);
    assert.deepEqual((await scanKnowledge(project)).chunks, []);
    fs.unlinkSync(nested);
    fs.renameSync(outside, nested);
    fs.renameSync(root, outside);
    fs.symlinkSync(outside, root);
    assert.deepEqual(await validateKnowledge(project, rows), []);
    await assert.rejects(scanKnowledge(project), /BOT_SEARCH_FAILED/);
  },
);

test("Git reads only regular committed HEAD blobs and rejects prior revisions", async (t) => {
  const { project, write, git, root } = setup(t, "git");
  write("docs/说明 文档.md", "committed");
  write("README.md", "committed overview");
  write("secret.ts", "excluded");
  write("blob.txt", Buffer.from([97, 0, 98]));
  write("too-big.ts", "x".repeat(128 * 1024 + 1));
  if (process.platform !== "win32") fs.symlinkSync("README.md", path.join(root, "linked.md"));
  git("add", "-A");
  git("commit", "-q", "-m", "snapshot");
  const head = git("rev-parse", "HEAD");
  write("README.md", "uncommitted");
  write("untracked.ts", "untracked");
  const snapshot = await scanKnowledge(project);
  assert.equal(snapshot.revision, head);
  assert.equal(snapshot.truncated, true);
  assert.equal(snapshot.chunks.length, 2);
  assert.ok(snapshot.chunks.every((c) => c.revision === head));
  assert.deepEqual(
    snapshot.chunks.map((c) => c.text),
    ["committed overview", "committed"],
  );
  const rows = snapshot.chunks.map(candidate);
  assert.deepEqual(await validateKnowledge(project, rows), snapshot.chunks);
  git("rm", "-q", "--", "docs/说明 文档.md");
  git("commit", "-q", "-m", "remove");
  assert.deepEqual(await validateKnowledge(project, rows), []);
  assert.deepEqual(
    (await scanKnowledge(project)).chunks.map((c) => c.text),
    ["committed overview"],
  );
});

test("limits oversized files, lines, chunk count and preserves smaller files", async (t) => {
  const { project, write } = setup(t);
  write("a.md", "line\n".repeat(6500));
  write("b.md", "b".repeat(750));
  write("c.md", "over limit".repeat(15000));
  write("x.md", "short");
  const snapshot = await scanKnowledge(project);
  assert.equal(snapshot.truncated, true);
  assert.equal(snapshot.chunks.length, 1200);
  assert.ok(snapshot.chunks.every((c) => c.text.length <= 640));
  assert.ok(snapshot.chunks.some((c) => c.path === "x.md"));
  assert.ok(!snapshot.chunks.some((c) => c.path === "c.md"));
  const last = snapshot.chunks.at(-1)!;
  assert.deepEqual(await validateKnowledge(project, [candidate(last)]), [last]);
});

test("the aggregate read budget is bounded and excludes an added nested Git repository", async (t) => {
  const { project, write } = setup(t);
  write("directory/example.ts", "indexed");
  for (let index = 0; index < 33; index++)
    write(
      "z" + String(index).padStart(2, "0") + ".txt",
      "v".repeat(127) + "\n" + " ".repeat(128 * 1024 - 128),
    );
  const snapshot = await scanKnowledge(project);
  assert.equal(snapshot.truncated, true);
  assert.equal(snapshot.chunks.length, 32);
  const item = snapshot.chunks.find((c) => c.path === "directory/example.ts")!;
  assert.deepEqual(await validateKnowledge(project, [candidate(item)]), [item]);
  write("directory/.git/config", "[core]");
  assert.deepEqual(await validateKnowledge(project, [candidate(item)]), []);
});

test(
  "Git pathspec metacharacters are literal and a Git metadata symlink is never accepted",
  { skip: process.platform === "win32" },
  async (t) => {
    const { project, git, root, parent, write } = setup(t, "git");
    write("docs/[a].md", "literal");
    write("docs/a.md", "matched-by-glob");
    git("add", "-A");
    git("commit", "-q", "-m", "docs");
    const snapshot = await scanKnowledge(project);
    const selected = snapshot.chunks.filter((c) => c.path === "docs/[a].md");
    assert.equal(selected.length, 1);
    const rows = selected.map(candidate);
    assert.deepEqual(await validateKnowledge(project, rows), selected);
    fs.renameSync(path.join(root, ".git"), path.join(parent, "metadata"));
    fs.symlinkSync(path.join(parent, "metadata"), path.join(root, ".git"));
    assert.deepEqual(await validateKnowledge(project, rows), []);
    await assert.rejects(scanKnowledge(project), /BOT_SEARCH_FAILED/);
  },
);
