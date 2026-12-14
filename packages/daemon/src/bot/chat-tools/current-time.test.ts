import assert from "node:assert/strict";
import test from "node:test";
import { testTools } from "./test-helpers.js";

test("get_current_time formats requested time zone and rejects invalid zone", async () => {
  const { invoke } = testTools();
  const ok = await invoke("get_current_time", { timeZone: "Asia/Shanghai" });
  assert.equal(ok.isError, undefined);
  const parsed = JSON.parse(ok.text);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.date, "2026-12-14");
  assert.equal(parsed.time, "08:30:00");

  const bad = await invoke("get_current_time", { timeZone: "Mars/Olympus" });
  assert.equal(bad.isError, true);
});

test("literal time requests stay local and use the language of the request", async () => {
  const { ask } = testTools();
  assert.match((await ask("现在几点？")) ?? "", /2026年/);
  assert.match((await ask("¿Qué hora es?")) ?? "", /diciembre/);
  assert.match((await ask("كم الساعة؟")) ?? "", /ديسمبر/);
  assert.equal(await ask("what time is it in Taipei?"), undefined);
});
