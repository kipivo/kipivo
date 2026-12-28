import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { test } from "vitest";
import workspace from "../../package.json" with { type: "json" };
import { runtimeCrates } from "./artifacts.js";

test("workspace runtimes and Node types agree with the toolchain pins", async () => {
  const nodeTypes: { version: string } = createRequire(import.meta.url)("@types/node/package.json");
  const tools = await readFile(new URL("../../mise.toml", import.meta.url), "utf8");
  const node = tools.match(/^node = "([^"]+)"/m)?.[1];
  const bun = tools.match(/^bun = "([^"]+)"/m)?.[1];
  assert.ok(node && bun);
  const major = node.split(".")[0];
  assert.equal(workspace.engines.node, major + ".x");
  assert.equal(process.versions.node.split(".")[0], major);
  assert.equal(nodeTypes.version.split(".")[0], major);
  assert.equal(workspace.packageManager, "bun@" + bun);
});

test("each product includes its own runtime dependency closure in release notices", () => {
  const packages = ["kipivo-cli", "kipivo-core", "clap", "reqwest", "tls", "dev", "build"].map(
    (name) => ({
      name,
      id: name,
      version: "1",
      source: name.startsWith("kipivo-") ? null : "registry",
      license: "MIT",
      manifest_path: "",
      authors: [],
    }),
  );
  const dependency = (pkg: string, kind: string | null = null) => ({ pkg, dep_kinds: [{ kind }] });
  const meta = {
    packages,
    resolve: {
      nodes: [
        { id: "kipivo-cli", deps: [dependency("clap"), dependency("kipivo-core")] },
        {
          id: "kipivo-core",
          deps: [dependency("reqwest"), dependency("dev", "dev"), dependency("build", "build")],
        },
        { id: "reqwest", deps: [dependency("tls")] },
      ],
    },
  };
  assert.deepEqual(
    runtimeCrates(meta, "kipivo-core").map((c) => c.name),
    ["reqwest", "tls"],
  );
  assert.deepEqual(
    runtimeCrates(meta, "kipivo-cli").map((c) => c.name),
    ["clap", "reqwest", "tls"],
  );
});
