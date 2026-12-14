import assert from "node:assert/strict";
import test from "node:test";
import type { ToolCall } from "@earendil-works/pi-ai";
import { testTools } from "./test-helpers.js";

test("exchange shortcuts preserve the requested direction and quote date, sending only currencies", async () => {
  const urls: string[] = [];
  const { ask } = testTools({
    fetchImpl: async (input, init) => {
      urls.push(String(input));
      assert.equal(init?.redirect, "error");
      assert.equal(init?.body, undefined);
      assert.ok(init?.signal);
      const [base, quote] = String(input).split("/").slice(-2);
      return Response.json({ base, quote, date: "2026-12-11", rate: base === "USD" ? 7 : 0.14 });
    },
  });
  for (const q of ["CNY/USD", "RMB/USD", "cny to usd"]) {
    const result = await ask(q);
    assert.match(result ?? "", /1 CNY ≈ 0.14 USD/);
    assert.match(result ?? "", /1 USD ≈ 7.1429 CNY/);
    assert.match(result ?? "", /2026-12-11 .*Frankfurter/);
    assert.doesNotMatch(result ?? "", /今天|today|2026-12-14/i);
    assert.equal(urls.at(-1), "https://api.frankfurter.dev/v2/rate/CNY/USD");
  }
  assert.match((await ask("100 USD to CNY")) ?? "", /100 USD ≈ 700 CNY/);
  assert.equal(urls.at(-1), "https://api.frankfurter.dev/v2/rate/USD/CNY");
  assert.match((await ask("1000.50 USD to CNY")) ?? "", /1,000.5 USD ≈ 7,003.5 CNY/);
  assert.equal(urls.at(-1), "https://api.frankfurter.dev/v2/rate/USD/CNY");
  const count = urls.length;
  for (const text of [
    "看下 今天CNY对USD的汇率",
    "人民币兑美元汇率是多少？",
    "What's the exchange rate for cny to usd today?",
    "100 美元能换多少人民币",
    "昨天CNY对USD的汇率",
    "解释代码里的 CNY/USD",
    "不要联网查美元兑人民币",
    "中国银行美元兑人民币现钞买入价",
    "CNY/USD trend",
    "abc/def",
    "5,00 USD to CNY",
    "USD/CNY/EUR",
    "美元兑人民币，提醒我",
  ]) {
    assert.equal(await ask(text), undefined, text);
  }
  assert.equal(urls.length, count);
});

test("get_exchange_rate validates currency codes, converted amounts and the provider response", async () => {
  const valid = { base: "USD", quote: "JPY", date: "2026-12-14", rate: 155.123 };
  let calls = 0;
  const { invoke } = testTools({
    fetchImpl: async () => {
      calls++;
      return Response.json({ ...valid, extra: "ignore" });
    },
  });
  const tool = (args: ToolCall["arguments"]) => invoke("get_exchange_rate", args);
  for (const data of [
    { base: "../", quote: "USD", amount: 1 },
    { base: "USD", quote: "USD", amount: 1 },
    { base: "USD", quote: "JPY", amount: -1 },
    { base: "USD", quote: "JPY", amount: Infinity },
  ]) {
    assert.equal((await tool(data)).isError, true);
  }
  assert.equal(calls, 0);
  const outcome = await tool({ base: "usd", quote: "jpy", amount: 2 });
  assert.deepEqual(JSON.parse(outcome.text), {
    ok: true,
    ...valid,
    amount: 2,
    converted: 310.246,
    source: "Frankfurter",
    url: "https://api.frankfurter.dev/v2/rate/USD/JPY",
  });
  for (const response of [
    new Response(null, { status: 503 }),
    new Response("not JSON"),
    Response.json({ ...valid, base: "CNY" }),
    Response.json({ ...valid, quote: "CNY" }),
    Response.json({ ...valid, date: "2026-02-31" }),
    Response.json({ ...valid, rate: 0 }),
    Response.json({ ...valid, rate: "1.2" }),
  ]) {
    const catalog = testTools({ fetchImpl: async () => response.clone() });
    assert.equal(
      (await catalog.answerShortcut("USD/JPY", AbortSignal.timeout(2000))).kind,
      "service_error",
    );
    assert.equal(
      (await catalog.invoke("get_exchange_rate", { base: "USD", quote: "JPY" })).isError,
      true,
    );
  }
  const stop = new AbortController();
  await assert.rejects(
    testTools({
      fetchImpl: async () => {
        stop.abort();
        return Response.json(valid);
      },
    }).ask("CNY/USD", stop.signal),
    { name: "AbortError" },
  );
});
