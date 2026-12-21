import assert from "node:assert/strict";
import path from "node:path";
import { test } from "vitest";
import { checkNativeArchitecture } from "./native.mjs";

const root = path.resolve("example");
const host = path.join(root, "apps/desktop/src-tauri");
const agent = path.join(root, "crates/agent");

function workspace() {
  return {
    workspace_root: root,
    workspace_members: ["host", "agent"],
    packages: [
      {
        id: "host",
        name: "kipivo-desktop",
        manifest_path: path.join(host, "Cargo.toml"),
        dependencies: [{ name: "tauri" }, { name: "kipivo-agent", path: agent }],
      },
      {
        id: "agent",
        name: "kipivo-agent",
        manifest_path: path.join(agent, "Cargo.toml"),
        dependencies: [
          { name: "tokio" },
          { name: "process-wrap" },
          { name: "portable-pty" },
          { name: "rustix", target: "cfg(unix)" },
          { name: "dunce", target: "cfg(windows)" },
          { name: "tempfile", kind: "dev" },
        ],
      },
    ],
  };
}

test("only the desktop host depends on the local agent", () => {
  const data = workspace();
  assert.deepEqual(checkNativeArchitecture(data), []);
  data.packages[1].dependencies.push(
    { name: "tauri", rename: "shell", target: "cfg(windows)" },
    { name: "reqwest", kind: "build" },
    { name: "keyring-core", kind: "dev" },
    { name: "tempfile" },
    { name: "kipivo-desktop", path: host },
  );
  const errors = checkNativeArchitecture(data);
  assert.equal(errors.length, 5);
  for (const name of ["tauri", "reqwest", "keyring-core", "tempfile", "kipivo-desktop"]) {
    assert.ok(errors.some((message) => message.includes(`"${name}"`)));
  }
});

test("path compatibility stays Windows-specific and terminal handling stays in the agent crate", () => {
  const data = workspace();
  const deps = data.packages[1].dependencies;
  assert.deepEqual(checkNativeArchitecture(data), []);
  deps.push({ name: "dunce" }, { name: "rustix" }, { name: "nix", target: "cfg(unix)" });
  data.packages[0].dependencies.push({ name: "portable-pty", rename: "pty" });
  assert.equal(checkNativeArchitecture(data).length, 4);
});

test("the agent can optionally derive Specta types without taking a Tauri dependency", () => {
  const data = workspace();
  const deps = data.packages[1].dependencies;
  deps.push({ name: "specta", optional: true, kind: null });
  assert.deepEqual(checkNativeArchitecture(data), []);
  deps.push({ name: "specta" }, { name: "tauri-specta", optional: true });
  assert.equal(checkNativeArchitecture(data).length, 2);
});

test("crate names and dependency paths must match registered workspace members", () => {
  const data = workspace();
  data.packages[0].dependencies.push(
    { name: "kipivo-agent" },
    { name: "kipivo-agent", path: path.join(root, "other") },
    { name: "other", path: agent },
  );
  data.packages[0].name = "other";
  data.packages[1].manifest_path = path.join(root, "crates/other/Cargo.toml");
  const errors = checkNativeArchitecture(data);
  assert.equal(errors.filter((e) => e.includes("forbidden native dependency")).length, 3);
  assert.match(errors.join("\n"), /expected crate name "kipivo-desktop"/);
  assert.match(errors.join("\n"), /crates\/other: register/);
  assert.match(errors.join("\n"), /crates\/agent: missing/);
});

test("JSON protocol decoding stays outside the production process crate", () => {
  const data = workspace();
  const deps = data.packages[1].dependencies;
  deps.push({ name: "serde_json", kind: "dev" });
  assert.deepEqual(checkNativeArchitecture(data), []);
  deps.push({ name: "serde_json", rename: "json" });
  assert.match(checkNativeArchitecture(data).join("\n"), /serde_json/);
});
