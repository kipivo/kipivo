import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished, test, vi } from "vitest";
import * as runtime from "../../../scripts/workspace/node-runtime.mjs";
import pins from "./tool-releases.json" with { type: "json" };
import { toolReleases, verifyDesktopTools, withDesktopTools } from "./tool-runtime.mjs";

vi.mock("node:child_process", { spy: true });

test("every packaged runtime has pinned search, browser and notice artifacts", () => {
  for (const target of Object.keys(pins.targets)) {
    const { rg, browser, notices, suffix } = toolReleases(target);
    assert.equal(suffix === ".exe", runtime.distribution(target).windows);
    for (const item of [rg, browser, notices]) {
      assert.match(item.hash, /^[a-f0-9]{64}$/);
      assert.ok(!item.archive.includes("/"));
      assert.ok(item.url.startsWith("https://"));
    }
    assert.ok(rg.url.endsWith("/" + rg.archive));
    assert.ok(browser.url.endsWith(suffix || pins.targets[target].platform));
  }
  const windows = toolReleases("aarch64-pc-windows-msvc");
  assert.deepEqual(toolReleases("aarch64-pc-windows-gnullvm"), windows);
  assert.ok(windows.rg.archive.includes("aarch64"));
  assert.ok(windows.browser.url.endsWith("win32-x64.exe"));
  assert.throws(() => toolReleases("../invalid"), /No pinned/);
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "kipivo-tools-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  return { root, target: "aarch64-apple-darwin", dev: false };
}

test("a corrupt cached tool stops staging before extraction or download", async () => {
  const options = await fixture();
  const cache = join(options.root, ".cache/tools");
  await mkdir(cache, { recursive: true });
  const { rg } = toolReleases(options.target);
  await writeFile(join(cache, rg.archive), "wrong");
  await assert.rejects(withDesktopTools(options, assert.fail), /checksum mismatch/);
  assert.deepEqual(await readdir(cache), [rg.archive]);
});

test("only executable copies are handed to Tauri and notice staging is cleaned on failure", async () => {
  const options = await fixture();
  const { root, target } = options;
  const { folder, rg, browser, notices } = toolReleases(target);
  await mkdir(join(root, folder));
  await mkdir(join(root, "package/cli/src/native/a11y"), { recursive: true });
  for (const entry of [
    folder + "/rg",
    folder + "/LICENSE-MIT",
    "package/LICENSE",
    "package/cli/src/native/a11y/LICENSE-axe-core.txt",
    "package/cli/src/native/a11y/LICENSE-axe-core-THIRD-PARTY.txt",
    browser.archive,
  ])
    await writeFile(join(root, entry), entry);
  for (const [file, source] of [
    [rg.archive, folder],
    [notices.archive, "package"],
  ])
    execFileSync("tar", ["-czf", join(root, file), "-C", root, source]);
  const cached = vi
    .spyOn(runtime, "verifiedArchive")
    .mockImplementation(async (item) => join(root, item.archive));
  onTestFinished(() => cached.mockRestore());
  for (const dev of [false, true]) {
    const prefix = dev ? "kipivo-dev-" : "kipivo-";
    await assert.rejects(
      withDesktopTools({ ...options, dev }, async (tools) => {
        assert.deepEqual(
          tools.externalBin,
          ["rg", "agent-browser"].map((tool) => ".cache/tools/" + prefix + tool),
        );
        assert.equal(await readFile(tools.rg, "utf8"), folder + "/rg");
        assert.equal(await readFile(tools.browser, "utf8"), browser.archive);
        const text = await readFile(tools.notices, "utf8");
        for (const label of [
          "LICENSE-MIT",
          "package/LICENSE",
          "LICENSE-axe-core.txt",
          "LICENSE-axe-core-THIRD-PARTY.txt",
        ])
          assert.ok(text.includes(label));
        throw new Error("fixture failure");
      }),
      /fixture failure/,
    );
  }
  assert.deepEqual(
    (await readdir(join(root, ".cache/tools"))).sort(),
    ["kipivo-agent-browser-", "kipivo-dev-agent-browser-", "kipivo-dev-rg-", "kipivo-rg-"].map(
      (name) => name + target,
    ),
  );
});

test("installed binaries report the pinned versions and embedded notices with an empty PATH", () => {
  const files = { rg: "rg", browser: "browser", desktop: "desktop" };
  const rg = "ripgrep " + pins.ripgrep;
  const browser = "agent-browser " + pins.browser;
  const invoke = vi.mocked(execFileSync);
  invoke
    .mockImplementationOnce((file, args, opts) => {
      assert.equal(file, files.rg);
      assert.deepEqual(args, ["--version"]);
      assert.equal(opts.env.PATH, "");
      return rg + " (rev test)\n";
    })
    .mockReturnValueOnce(browser + "\n")
    .mockImplementationOnce((file, args) => {
      assert.equal(file, files.desktop);
      assert.deepEqual(args, ["--third-party-notices"]);
      return rg + "\n" + browser;
    });
  verifyDesktopTools(files, tmpdir());
  invoke.mockReturnValueOnce(rg + "0");
  assert.throws(() => verifyDesktopTools(files, tmpdir()), /version/);
  invoke.mockReturnValueOnce(rg).mockReturnValueOnce(browser).mockReturnValueOnce(rg);
  assert.throws(() => verifyDesktopTools(files, tmpdir()), /notices/);
});
