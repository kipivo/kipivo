import assert from "node:assert/strict";
import { link, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { onTestFinished, test } from "vitest";
import rules from "../../../apps/desktop/contracts/rules.json" with { type: "json" };
import { projectTools } from "./tools.js";

async function project() {
  const base = await realpath(await mkdtemp(join(tmpdir(), "kipivo-fixture-")));
  onTestFinished(() => rm(base, { recursive: true, force: true }));
  const root = join(base, "project");
  await mkdir(root);
  const tools: AgentTool[] = projectTools(root, "workspaceWrite");
  function use(name: string, args: Record<string, unknown>, signal?: AbortSignal) {
    const tool = tools.find((item) => item.name === name);
    assert.ok(tool);
    return tool.execute("call", args, signal);
  }
  return { base, root, use };
}

test("project tools reject traversal, linked entries, private paths, and binary data", async () => {
  const { root, base, use } = await project();
  assert.deepEqual(projectTools(join(root, ".kipivo-dev", "sessions"), "fullAccess"), []);
  const outside = join(base, "outside");
  await writeFile(outside, "unchanged");
  await link(outside, join(root, "linked"));
  await writeFile(join(root, ".env"), "private");
  await writeFile(join(root, "image"), new Uint8Array([0, 2, 3]));
  await assert.rejects(use("read", { path: "image" }));
  const paths = [
    "../outside",
    outside,
    "linked",
    ...rules.sensitivePaths.blockedNames,
    ...rules.sensitivePaths.blockedEnvExamples,
    ...rules.sensitivePaths.blockedExtensions.map((ext) => `sample.${ext}`),
    ".git/config",
    ".kipivo/providers.json",
    ".kipivo-dev/sessions/file",
    "..\\outside",
    "./../outside",
    "C:\\other",
  ];
  if (process.platform !== "win32") {
    await symlink(outside, join(root, "link"));
    await symlink(base, join(root, "link-dir"));
    paths.push("link", "link-dir/outside");
  }
  for (const path of paths) {
    await assert.rejects(use("read", { path }));
    await assert.rejects(use("write", { path, content: "wrong" }));
  }
  assert.equal(await readFile(outside, "utf8"), "unchanged");
  assert.equal(await readFile(join(root, ".env"), "utf8"), "private");
  assert.ok(!JSON.stringify(await use("list", { path: "." })).includes(".env"));
  assert.deepEqual(
    projectTools(root, "readOnly").map((t) => t.name),
    ["list", "read"],
  );
});

test("edits require one match, preserve literal replacements, and stop before writing", async () => {
  const { root, use } = await project();
  const path = "sub/example";
  await use("write", { path, content: "a+a" });
  await use("edit", { path, before: "a", after: "b" });
  await assert.rejects(use("write", { path, content: "ignored" }, AbortSignal.abort()));
  assert.equal(await readFile(join(root, path), "utf8"), "a+a");
  await use("edit", { path, before: "+", after: "$&" });
  assert.equal(await readFile(join(root, path), "utf8"), "a$&a");
});
