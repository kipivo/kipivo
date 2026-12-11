import assert from "node:assert/strict";
import test from "node:test";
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
