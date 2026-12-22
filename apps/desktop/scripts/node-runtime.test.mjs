import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, vi } from "vitest";
import * as runtime from "../../../scripts/workspace/node-runtime.mjs";
import { buildTarget, verifyBundledNode, withBundledNode } from "./node-runtime.mjs";
import * as tools from "./tool-runtime.mjs";

vi.mock("node:child_process", { spy: true });

test("desktop flags select the target, ignoring arguments after the separator", () => {
  const target = "aarch64-apple-darwin";
  for (const flags of [
    ["--target", target],
    ["-t", target],
    ["--target=" + target],
    ["-t" + target],
  ]) {
    assert.equal(buildTarget(["dev", "--ci", ...flags], "other"), target);
  }
  assert.equal(buildTarget(["--", "--target", "other"], target), target);
  assert.throws(() => buildTarget(["--target"]), /Missing/);
});

const target = "aarch64-apple-darwin";
const notice = Buffer.from("Fixture copyright\r\nPermissions\n");

function mockDistribution(onTestFinished) {
  const extract = vi.spyOn(runtime, "extractNode").mockImplementation(async (triple, _, temp) => {
    const binary = join(temp, "node");
    const license = join(temp, "LICENSE");
    await writeFile(binary, "fixture");
    await writeFile(license, notice);
    return { binary, license, windows: runtime.distribution(triple).windows };
  });
  onTestFinished(() => extract.mockRestore());
}

test.for(["success", "failure"])(
  "only the runtime executable remains after build %s",
  async (result, { onTestFinished }) => {
    const root = await mkdtemp(join(tmpdir(), "kipivo-bundle-"));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    mockDistribution(onTestFinished);
    const build = withBundledNode(
      { name: "kipivo-node", target, root },
      async ({ bundle, license }) => {
        assert.deepEqual(bundle, { externalBin: [".cache/node/kipivo-node"] });
        assert.deepEqual(await readFile(license), notice);
        if (result === "failure") throw new Error("Simulated build failure");
      },
    );
    if (result === "failure") await assert.rejects(build, /Simulated build failure/);
    else await build;
    assert.deepEqual(await readdir(join(root, ".cache/node")), ["kipivo-node-" + target]);
  },
);

test("installer verification checks the exact notice and a standalone settings request", async ({
  onTestFinished,
}) => {
  mockDistribution(onTestFinished);
  vi.stubEnv("CARGO_BUILD_TARGET", target);
  onTestFinished(() => vi.unstubAllEnvs());
  const directory = await mkdtemp(join(tmpdir(), "kipivo-check-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const script = join(directory, "fixture.mjs");
  const executables = { desktop: "fixture-desktop", node: process.execPath };
  const verify = vi.spyOn(tools, "verifyDesktopTools").mockImplementation(() => {});
  onTestFinished(() => verify.mockRestore());
  await writeFile(
    script,
    `
    import { readFileSync, realpathSync, existsSync } from "node:fs";
    import { dirname } from "node:path";
    const [, , mode, profile] = process.argv;
    if (process.env.PATH || mode !== "settings" || realpathSync(dirname(profile)) !== realpathSync(process.cwd()) || existsSync(profile))
      process.exit(1);
    if (JSON.parse(readFileSync(0,"utf8")).type === "list") console.log("[]");
  `,
  );
  vi.mocked(execFileSync).mockImplementationOnce((file, args) => {
    assert.equal(file, executables.desktop);
    assert.deepEqual(args, ["--node-license"]);
    return notice;
  });
  await verifyBundledNode(executables, script);
  assert.equal(verify.mock.calls[0][0], executables);
  vi.mocked(execFileSync).mockReturnValueOnce(notice.subarray(1));
  await assert.rejects(verifyBundledNode(executables, script), /license does not match/);
  await writeFile(script, 'console.log("unavailable")');
  vi.mocked(execFileSync).mockReturnValueOnce(notice);
  await assert.rejects(verifyBundledNode(executables, script), /Unexpected/);
});
