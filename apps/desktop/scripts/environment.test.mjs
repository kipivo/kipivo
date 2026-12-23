import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "vitest";
import config from "../src-tauri/tauri.conf.json" with { type: "json" };
import {
  configureRust,
  desktopCommand,
  desktopWebEnv,
  packagedExecutables,
} from "./environment.mjs";

test("local Rust builds combine incremental workspace crates with cached dependencies", () => {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  for (const wrapper of ["sccache", "/opt/bin/sccache", "C:\\bin\\sccache.exe"]) {
    const dev = { CARGO_BUILD_RUSTC_WRAPPER: wrapper };
    configureRust(dev, "dev");
    assert.equal(dev.CARGO_INCREMENTAL, "1");
    assert.equal(dev.SCCACHE_ALLOW_INCREMENTAL, "1");
    assert.equal(dev.SCCACHE_BASEDIRS, root);
  }
  for (const task of ["check", "build", "tools"]) {
    const env = { RUSTC_WRAPPER: "sccache" };
    configureRust(env, task);
    assert.equal(env.CARGO_INCREMENTAL, "0");
    assert.equal(env.SCCACHE_ALLOW_INCREMENTAL, undefined);
  }
});

test("the desktop wrapper respects explicit compiler and cache settings", () => {
  for (const env of [
    {},
    { RUSTC_WRAPPER: "other" },
    { RUSTC_WRAPPER: "", CARGO_BUILD_RUSTC_WRAPPER: "sccache" },
    { RUSTC_WRAPPER: "sccache", CARGO_INCREMENTAL: "0", SCCACHE_BASEDIRS: "/custom" },
    {
      RUSTC_WRAPPER: "sccache",
      CARGO_INCREMENTAL: "1",
      SCCACHE_ALLOW_INCREMENTAL: "0",
      SCCACHE_BASEDIRS: "/custom",
    },
  ]) {
    const original = { ...env };
    configureRust(env, "dev");
    assert.deepEqual(env, original);
  }
});

test("desktop web development isolates the site, database and account integrations", () => {
  const env = {
    WEB_PORT: "5555",
    API_PORT: "5556",
    API_UPSTREAM_URL: "https://api.example.test",
    BETTER_AUTH_URL: "https://app.example.test",
    DATABASE_URL: "unused",
    KIPIVO_E2E_DATABASE_URL: "unused",
    GITHUB_CLIENT_ID: "unused",
    AUTH_EMAIL_WEBHOOK_URL: "https://example.test/",
    PATH: "/example",
  };
  const dev = desktopWebEnv(env);
  assert.equal(dev.DATABASE_URL, "");
  assert.equal(dev.KIPIVO_E2E_DATABASE_URL, "");
  assert.equal(dev.BETTER_AUTH_URL, `http://127.0.0.1:${dev.WEB_PORT}`);
  assert.equal(dev.API_UPSTREAM_URL, `http://127.0.0.1:${dev.API_PORT}`);
  assert.equal(dev.GITHUB_CLIENT_ID, "");
  assert.equal(dev.AUTH_EMAIL_WEBHOOK_URL, "");
  assert.ok(dev.BETTER_AUTH_SECRET !== desktopWebEnv(env).BETTER_AUTH_SECRET);
  assert.equal(dev.PATH, env.PATH);
  assert.equal(env.DATABASE_URL, "unused");
});

test("production keeps the original installation and accepts Tauri flags", () => {
  const flags = ["--ci", "--bundles", "dmg"];
  assert.equal(config.identifier, "com.kipivo.desktop");
  assert.equal(config.productName, "Kipivo");
  assert.deepEqual(desktopCommand("build", []), { args: ["build"], node: "kipivo-node" });
  assert.deepEqual(desktopCommand("build", flags), {
    args: ["build", ...flags],
    node: "kipivo-node",
  });
  assert.deepEqual(desktopCommand("build", ["prod", ...flags]), {
    args: ["build", ...flags],
    node: "kipivo-node",
  });
});

test("the dev server and dev installer share a distinct identity and window geometry", () => {
  const server = desktopCommand("dev", ["--no-watch"]);
  assert.equal(server.targetDir, undefined);
  assert.equal(server.node, undefined);
  const [task, option, json, ...flags] = server.args;
  assert.equal(task, "dev");
  assert.equal(option, "--config");
  assert.deepEqual(flags, ["--no-watch"]);
  const dev = JSON.parse(json);
  assert.equal(dev.productName, "Kipivo Dev");
  assert.equal(dev.identifier, "com.kipivo.desktop.dev");
  assert.equal(dev.mainBinaryName, "kipivo-desktop-dev");
  assert.deepEqual(dev.app.windows, [{ ...config.app.windows[0], title: "Kipivo Dev" }]);
  assert.equal(config.app.windows[0].title, "Kipivo");
  const installer = desktopCommand("build", ["dev", "--ci", "--bundles", "deb"]);
  assert.equal(installer.node, "kipivo-dev-node");
  assert.equal(installer.targetDir, fileURLToPath(new URL("../../../target/dev", import.meta.url)));
  assert.deepEqual(installer.args, ["build", "--config", json, "--ci", "--bundles", "deb"]);
});

test("native release verification selects matching desktop and runtime executables", () => {
  const root = resolve("target");
  const dev = join(root, "dev/release/bundle/macos/Kipivo Dev.app/Contents/MacOS");
  const prod = join(root, "release/bundle/macos/Kipivo.app/Contents/MacOS");
  assert.deepEqual(packagedExecutables("dev", root, "darwin"), {
    desktop: join(dev, "kipivo-desktop-dev"),
    node: join(dev, "kipivo-dev-node"),
    rg: join(dev, "kipivo-dev-rg"),
    browser: join(dev, "kipivo-dev-agent-browser"),
  });
  assert.deepEqual(packagedExecutables("prod", root, "darwin"), {
    desktop: join(prod, "kipivo-desktop"),
    node: join(prod, "kipivo-node"),
    rg: join(prod, "kipivo-rg"),
    browser: join(prod, "kipivo-agent-browser"),
  });
  assert.deepEqual(packagedExecutables("prod", root, "win32"), {
    desktop: join(root, "release/kipivo-desktop.exe"),
    node: join(root, "release/kipivo-node.exe"),
    rg: join(root, "release/kipivo-rg.exe"),
    browser: join(root, "release/kipivo-agent-browser.exe"),
  });
  assert.deepEqual(packagedExecutables("dev", root, "linux"), {
    desktop: join(root, "dev/release/kipivo-desktop-dev"),
    node: join(root, "dev/release/kipivo-dev-node"),
    rg: join(root, "dev/release/kipivo-dev-rg"),
    browser: join(root, "dev/release/kipivo-dev-agent-browser"),
  });
});

test("an unknown environment cannot silently create a production installer", () => {
  assert.throws(() => desktopCommand("build", ["deev"]), /Unknown desktop environment/);
});

test("only the dev installer overrides a custom Cargo target directory", () => {
  const root = fileURLToPath(new URL("../../../custom output/", import.meta.url));
  assert.equal(desktopCommand("build", ["dev"], root).targetDir, join(root, "dev"));
  assert.equal(desktopCommand("build", ["prod"], root).targetDir, undefined);
  assert.equal(desktopCommand("build", [], root).targetDir, undefined);
  assert.equal(desktopCommand("dev", [], root).targetDir, undefined);
});

test("relative Cargo target paths stay relative to Tauri's Rust project", () => {
  const root = join("..", "artifacts");
  const dev = desktopCommand("build", ["dev"], root);
  assert.equal(dev.targetDir, join(root, "dev"));
  const tauri = fileURLToPath(new URL("../src-tauri/", import.meta.url));
  assert.equal(
    resolve(tauri, dev.targetDir),
    fileURLToPath(new URL("../artifacts/dev", import.meta.url)),
  );
  assert.equal(desktopCommand("build", ["prod"], root).targetDir, undefined);
});

test("an empty Cargo target cannot redirect the installer into src-tauri/dev", () => {
  assert.throws(() => desktopCommand("build", ["dev"], ""), /CARGO_TARGET_DIR/);
});
