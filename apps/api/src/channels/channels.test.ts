import assert from "node:assert/strict";
import test from "node:test";
import { createCloudApiApp } from "../app.js";
import {
  dispatchExternalChannelEvent,
  formatChannelRequestBody,
  validateZeroContentChannelEvent,
  type ExternalChannelKind,
} from "./index.js";

test("External channel dispatcher enforces ADR-001 zero-content rule and formats Feishu/Slack/Telegram/Bark/Webhook payloads", async () => {
  assert.throws(
    () =>
      validateZeroContentChannelEvent({
        eventKind: "approval.requested",
        workspaceId: "ws_1",
        approvalId: "apr_1",
        hostLabel: "Mac Studio",
        sentAt: "2026-12-12T00:00:00.000Z",
        prompt: "SECRET_PROMPT_LEAK",
      }),
    /zero-content rule/,
  );

  const event = validateZeroContentChannelEvent({
    eventKind: "approval.requested",
    workspaceId: "ws_prod",
    approvalId: "apr_99",
    hostLabel: "Mac Studio",
    sentAt: "2026-12-12T00:00:00.000Z",
  });

  const kinds: ExternalChannelKind[] = ["feishu", "slack", "telegram", "bark", "webhook"];
  for (const kind of kinds) {
    const body = formatChannelRequestBody(
      { kind, webhookUrl: `https://hooks.example/${kind}`, chatId: "12345" },
      event,
    );
    const json = JSON.stringify(body);
    assert.equal(json.includes("kipivo://workspace/ws_prod/approval/apr_99"), true);
  }

  let capturedUrl = "";
  let capturedAuth = "";
  const result = await dispatchExternalChannelEvent({
    target: {
      kind: "feishu",
      webhookUrl: "https://open.feishu.cn/open-apis/bot/v2/hook/demo",
      authToken: "tok_demo",
    },
    rawEvent: event,
    fetchImpl: (async (input, init) => {
      capturedUrl = String(input);
      const headers = init?.headers as Record<string, string> | undefined;
      capturedAuth = headers?.authorization ?? "";
      return new Response(JSON.stringify({ code: 0 }), { status: 200 });
    }) as typeof fetch,
  });

  assert.equal(result.ok, true);
  assert.equal(result.status, 200);
  assert.equal(capturedUrl, "https://open.feishu.cn/open-apis/bot/v2/hook/demo");
  assert.equal(capturedAuth, "Bearer tok_demo");
});

test("POST /api/channels/dispatch requires auth, rejects plaintext leaks with 400, and dispatches valid zero-content events", async () => {
  const dispatched: string[] = [];
  const app = createCloudApiApp({
    channelFetchImpl: (async (input, init) => {
      dispatched.push(`${String(input)}|${String(init?.body ?? "")}`);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch,
  });

  // Unauthenticated -> 401
  const unauthRes = await app.request("http://localhost/api/channels/dispatch", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      target: { kind: "slack", webhookUrl: "https://hooks.slack.example/test" },
      event: {},
    }),
  });
  assert.equal(unauthRes.status, 401);

  // Sign up to obtain session cookie
  const signUp = await app.request("http://localhost/api/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      email: "channels@kipivo.dev",
      password: "strong-password-123",
      name: "Channel User",
    }),
  });
  assert.equal(signUp.status, 200);
  const cookie = signUp.headers.get("set-cookie")?.split(";")[0] ?? "";

  // Plaintext leak -> 400 ZERO_CONTENT_VIOLATION
  const leakRes = await app.request("http://localhost/api/channels/dispatch", {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({
      target: { kind: "slack", webhookUrl: "https://hooks.slack.example/test" },
      event: {
        eventKind: "approval.requested",
        workspaceId: "ws_1",
        approvalId: "apr_1",
        hostLabel: "MacBook",
        sentAt: "2026-12-12T00:00:00.000Z",
        diff: "SECRET DIFF",
      },
    }),
  });
  assert.equal(leakRes.status, 400);

  // Valid zero-content event -> 200
  const okRes = await app.request("http://localhost/api/channels/dispatch", {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({
      target: { kind: "slack", webhookUrl: "https://hooks.slack.example/test" },
      event: {
        eventKind: "approval.requested",
        workspaceId: "ws_1",
        approvalId: "apr_1",
        hostLabel: "MacBook",
        sentAt: "2026-12-12T00:00:00.000Z",
      },
    }),
  });
  assert.equal(okRes.status, 200);
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0]?.includes("kipivo://workspace/ws_1/approval/apr_1"), true);
});
