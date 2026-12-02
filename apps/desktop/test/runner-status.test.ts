import { test } from "bun:test";
import assert from "node:assert/strict";
import { runnerStatusLabel } from "../src/features/desktop/runner-status";

test("Desktop runner status codes render localized English and Chinese labels", () => {
  assert.equal(runnerStatusLabel("checking", "en"), "Checking local runner…");
  assert.equal(runnerStatusLabel("reused", "en"), "Local runner reused");
  assert.equal(runnerStatusLabel("started", "en"), "Local runner started");
  assert.equal(runnerStatusLabel("checking", "zh"), "正在检测本机 Runner…");
  assert.equal(runnerStatusLabel("reused", "zh"), "已复用本机 Runner");
  assert.equal(runnerStatusLabel("started", "zh"), "已启动本机 Runner");
  assert.equal(runnerStatusLabel("Unexpected error", "zh"), "Unexpected error");
});
