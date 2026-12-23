import assert from "node:assert/strict";
import { access, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, vi } from "vitest";
import { withDevRuntime } from "./dev-runtime.mjs";

async function fixture(run) {
  const root = await mkdtemp(join(tmpdir(), "kipivo-runtime-"));
  const directory = join(root, "out");
  const source = join(root, "worker.js");
  const path = join(directory, "agent.mjs");
  const failure = join(root, "failed");
  try {
    await writeFile(
      join(root, "vite.config.mjs"),
      `import { writeFileSync } from "node:fs";
      export default {
        logLevel: "silent",
        build: {
          ssr: "worker.js",
          rolldownOptions: { output: { entryFileNames: "agent.mjs" } },
        },
        plugins: [{
          name: "observe-failure",
          buildEnd(error) { if (error) writeFileSync(new URL("./failed", import.meta.url), "failed"); },
        }],
      };`,
    );
    await writeFile(source, 'export const fixture = "first";');
    const options = { directory, entries: [{ root, name: "agent" }] };
    await run({ source, path, failure, options });
    assert.deepEqual(await readdir(directory), ["agent.mjs"]);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}

test("one-off development builds reuse identical modules and fail before launch on errors", async () => {
  await fixture(async ({ source, path, options }) => {
    const launch = vi.fn(async () => (await stat(path, { bigint: true })).mtimeNs);
    const original = await withDevRuntime({ ...options, watch: false }, launch);
    assert.equal(await withDevRuntime({ ...options, watch: false }, launch), original);
    await writeFile(source, "export const broken = ;");
    await assert.rejects(withDevRuntime({ ...options, watch: false }, launch));
    assert.equal(launch.mock.calls.length, 2);
    assert.equal((await stat(path, { bigint: true })).mtimeNs, original);
  });
});

test("a failed watched build preserves the running module until the source is fixed", async () => {
  await fixture(async ({ source, path, failure, options }) => {
    const previous = process.env.NODE_ENV;
    await withDevRuntime({ ...options, watch: true }, async () => {
      assert.equal(process.env.NODE_ENV, previous);
      const original = await readFile(path, "utf8");
      assert.match(original, /first/);
      if (process.platform !== "win32") assert.equal((await stat(path)).mode & 0o077, 0);
      await writeFile(source, "export const broken = ;");
      await vi.waitFor(() => access(failure), { timeout: 5000 });
      assert.equal(await readFile(path, "utf8"), original);
      await writeFile(source, 'export const fixture = "fixed";');
      await vi.waitFor(async () => assert.match(await readFile(path, "utf8"), /fixed/), {
        timeout: 5000,
      });
    });
  });
}, 15000);
