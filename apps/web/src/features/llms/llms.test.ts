import assert from "node:assert/strict";
import { test } from "vitest";
import {
  redirectToLlmsTxt,
  renderLlmsFullTxt,
  renderLlmsTxt,
  serveLlmsFullTxt,
  serveLlmsTxt,
} from "./llms.js";

test("llms.txt follows the llmstxt.org Markdown format with valid origin links", async () => {
  const origin = "https://mygo.kipivo.com";
  const body = renderLlmsTxt(origin);
  assert.ok(body.startsWith("# Kipivo\n\n> "));
  assert.ok(body.includes("kipivo/kipivo/blob/canary/docs/cli.md#run-on-linux"));
  assert.ok(body.includes("## Product & Web Portal"));
  assert.ok(body.includes("## API & OpenAPI"));
  assert.ok(body.includes(`(${origin}/llms-full.txt)`));
  assert.ok(body.includes(`(${origin}/api/openapi.json)`));

  const getRes = serveLlmsTxt(new Request(`${origin}/llms.txt`));
  assert.equal(getRes.status, 200);
  assert.equal(getRes.headers.get("content-type"), "text/markdown; charset=utf-8");
  assert.equal(getRes.headers.get("x-content-type-options"), "nosniff");
  assert.equal(await getRes.text(), body);

  const headRes = serveLlmsTxt(new Request(`${origin}/llms.txt`, { method: "HEAD" }));
  assert.equal(headRes.status, 200);
  assert.equal(await headRes.text(), "");
});

test("llms-full.txt documents architecture, settings sync, and API routes", async () => {
  const origin = "https://mygo.kipivo.com";
  const res = serveLlmsFullTxt(new Request(`${origin}/llms-full.txt`));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "text/markdown; charset=utf-8");
  const text = await res.text();
  assert.equal(text, renderLlmsFullTxt(origin));
  assert.ok(text.includes("CGO_ENABLED=0"));
  assert.ok(text.includes("kipivo repl"));
  assert.ok(text.includes("crates/agent"));
  assert.ok(text.includes("/api/desktop/web-search"));
  assert.doesNotMatch(text, /packages\/agent|kipivo-agent|kipivo-mygo|Bun AOT/);
  assert.ok(text.includes("/api/openapi.json"));
  assert.ok(text.includes("/api/v1"));
  assert.ok(text.includes("/api/desktop/preferences"));
});

test("llm.txt permanently redirects to /llms.txt", () => {
  const res = redirectToLlmsTxt(new Request("https://mygo.kipivo.com/llm.txt"));
  assert.equal(res.status, 308);
  assert.equal(res.headers.get("location"), "/llms.txt");
});
