import { test } from "bun:test";
import assert from "node:assert/strict";
import configFn from "../vite.config";

test("Web dev server proxies control-plane health endpoints alongside RPC and WS", () => {
  const resolved =
    typeof configFn === "function"
      ? configFn({ command: "serve", mode: "development", isSsrBuild: false, isPreview: false })
      : configFn;
  const proxy = (resolved as { server?: { proxy?: Record<string, { target?: string }> } }).server
    ?.proxy;
  assert.ok(proxy, "Expected Vite dev proxy map");
  for (const path of ["/api", "/rpc", "/sse", "/device", "/ws/runner", "/healthz", "/readyz"]) {
    assert.ok(proxy[path]?.target, `Expected dev proxy entry for ${path}`);
  }
});
