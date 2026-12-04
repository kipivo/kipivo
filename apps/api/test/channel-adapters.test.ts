import { expect, test } from "bun:test";
import {
  createCipheriv,
  createHash,
  createHmac,
  generateKeyPairSync,
  randomBytes,
  sign,
} from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { BotRuntime, BotTurnHooks, BotTurnInput } from "@kipivo/agent-runtime";
import { openMergeApproval } from "../src/bots/bot-approvals";
import type { ChannelFetch } from "../src/channels/adapter";
import { createDiscordAdapter } from "../src/channels/discord";
import { createFeishuAdapter } from "../src/channels/feishu";
import { queueChannelReply } from "../src/channels/outbox";
import { createSlackAdapter } from "../src/channels/slack";
import {
  approvals,
  artifacts,
  channelOutbox,
  cloudTurns,
  memories,
  messages,
  runs,
} from "@kipivo/db/schema";
import { harness, login, waitFor } from "./harness";

const signingSecret = "slack-fixture";
const encryptKey = "feishu-fixture";
const verificationToken = "feishu-token-fixture";
const keys = generateKeyPairSync("ed25519");
const publicKey = keys.publicKey
  .export({ format: "der", type: "spki" })
  .subarray(-32)
  .toString("hex");
const now = () => String(Math.floor(Date.now() / 1000));
let sequence = 1000;
const next = () => String(++sequence);
const channels = { slack: "C123", discord: "201", feishu: "oc_test1" };
type Provider = keyof typeof channels;
const providers = ["slack", "discord", "feishu"] as const;

function fixture(runtime?: BotRuntime) {
  const calls: { platform: Provider; method: string; body: Record<string, unknown> }[] = [];
  const discord = { gate: undefined as Promise<void> | undefined };
  const transport =
    (platform: Provider): ChannelFetch =>
    async (url, init) => {
      const method = new URL(url).pathname;
      const body = JSON.parse(String(init?.body ?? "{}"));
      calls.push({ platform, method, body });
      if (platform === "discord") {
        await discord.gate;
        return Response.json({ id: next() });
      }
      if (platform === "slack") return Response.json({ ok: true, ts: "100." + next() });
      return method.endsWith("/internal")
        ? Response.json({ code: 0, tenant_access_token: "tenant-fixture", expire: 7200 })
        : Response.json({ code: 0, data: { message_id: "om_" + next() } });
    };
  const adapters = {
    telegram: undefined,
    slack: createSlackAdapter({
      token: "mock",
      signingSecret,
      botUserId: "UBOT",
      fetch: transport("slack"),
    }),
    discord: createDiscordAdapter({
      token: "mock",
      publicKey,
      applicationId: "100",
      fetch: transport("discord"),
    }),
    feishu: createFeishuAdapter({
      appId: "cli_test",
      appSecret: "mock",
      encryptKey,
      verificationToken,
      botOpenId: "ou_bot",
      fetch: transport("feishu"),
    }),
  };
  return { calls, discord, run: () => harness({ channelAdapters: adapters, botRuntime: runtime }) };
}

function slackForm(value: Record<string, string>) {
  return new URLSearchParams(value).toString();
}

function feishuEvent(event_type: string, event: unknown) {
  return {
    schema: "2.0",
    header: { event_type, event_id: next(), app_id: "cli_test", token: verificationToken },
    event,
  };
}

function feishuEncrypted(payload: object) {
  const iv = randomBytes(16);
  const cipher = createCipheriv(
    "aes-256-cbc",
    createHash("sha256").update(encryptKey).digest(),
    iv,
  );
  return {
    encrypt: Buffer.concat([iv, cipher.update(JSON.stringify(payload)), cipher.final()]).toString(
      "base64",
    ),
  };
}

function post(
  url: URL,
  platform: Provider,
  payload: string | object,
  { timestamp = now(), tamper = false, unsigned = false } = {},
) {
  const raw = typeof payload === "string" ? payload : JSON.stringify(payload);
  const headers = new Headers({
    "content-type":
      typeof payload === "string" ? "application/x-www-form-urlencoded" : "application/json",
  });
  if (!unsigned && platform === "slack") {
    headers.set("X-Slack-Request-Timestamp", timestamp);
    headers.set(
      "X-Slack-Signature",
      "v0=" +
        createHmac("sha256", signingSecret)
          .update("v0:" + timestamp + ":" + raw)
          .digest("hex"),
    );
  }
  if (!unsigned && platform === "discord") {
    headers.set("X-Signature-Timestamp", timestamp);
    headers.set(
      "X-Signature-Ed25519",
      sign(null, Buffer.from(timestamp + raw), keys.privateKey).toString("hex"),
    );
  }
  if (!unsigned && platform === "feishu") {
    headers.set("X-Lark-Request-Timestamp", timestamp);
    headers.set("X-Lark-Request-Nonce", "nonce");
    headers.set(
      "X-Lark-Signature",
      createHash("sha256")
        .update(timestamp + "nonce" + encryptKey + raw)
        .digest("hex"),
    );
  }
  return fetch(new URL("/channels/" + platform + "/webhook", url), {
    headers,
    method: "POST",
    body: tamper ? raw + " " : raw,
  });
}

function link(provider: Provider, code: string, chatId = channels[provider]) {
  switch (provider) {
    case "slack":
      return slackForm({
        command: "/kipivo_link",
        team_id: "T123",
        channel_id: chatId,
        channel_name: "team",
        user_id: "UOWNER",
        text: code,
        trigger_id: next(),
      });
    case "discord":
      return {
        id: next(),
        type: 2,
        guild_id: "300",
        channel_id: chatId,
        application_id: "100",
        member: { user: { id: "500" } },
        data: { name: "kipivo_link", options: [{ name: "code", type: 3, value: code }] },
      };
    case "feishu":
      return message(provider, "/kipivo_link " + code, true, true, chatId);
  }
}

function message(
  provider: Provider,
  text: string,
  owner: boolean,
  explicit = true,
  chatId = channels[provider],
) {
  switch (provider) {
    case "slack":
      return {
        type: "event_callback",
        team_id: "T123",
        event_id: "Ev" + next(),
        event: {
          type: explicit ? "app_mention" : "message",
          channel: chatId,
          ts: "101." + next(),
          user: owner ? "UOWNER" : "UGUEST",
          text: explicit ? "<@UBOT> " + text : text,
        },
      };
    case "discord":
      return {
        id: next(),
        type: 2,
        channel_id: chatId,
        guild_id: "300",
        application_id: "100",
        member: { user: { id: owner ? "500" : "501" } },
        data: { name: "kipivo_ask", options: [{ name: "question", type: 3, value: text }] },
      };
    case "feishu":
      return feishuEvent("im.message.receive_v1", {
        sender: { sender_type: "user", sender_id: { open_id: owner ? "ou_owner" : "ou_guest" } },
        message: {
          message_id: "om_" + next(),
          chat_id: chatId,
          chat_type: "group",
          message_type: "text",
          content: JSON.stringify({
            text: text.startsWith("/") || !explicit ? text : "@_user_1 " + text,
          }),
          mentions:
            text.startsWith("/") || !explicit
              ? []
              : [{ key: "@_user_1", id: { open_id: "ou_bot" } }],
        },
      });
  }
}

function callback(
  platform: Provider,
  mid: string,
  aid: string,
  owner: boolean,
  decision = "approve",
) {
  const selected = "ka:" + decision + ":" + aid;
  const chatId = channels[platform];
  switch (platform) {
    case "slack":
      return slackForm({
        payload: JSON.stringify({
          type: "block_actions",
          team: { id: "T123" },
          channel: { id: chatId },
          user: { id: owner ? "UOWNER" : "UGUEST" },
          container: { message_ts: mid },
          actions: [{ value: selected, action_ts: "105." + next() }],
        }),
      });
    case "discord":
      return {
        id: next(),
        type: 3,
        channel_id: chatId,
        guild_id: "300",
        application_id: "100",
        member: { user: { id: owner ? "500" : "501" } },
        message: { id: mid },
        data: { component_type: 2, custom_id: selected },
      };
    case "feishu":
      return feishuEvent("card.action.trigger", {
        operator: { open_id: owner ? "ou_owner" : "ou_guest" },
        context: { open_chat_id: chatId, open_message_id: mid },
        action: { tag: "button", value: { kipivo: selected } },
      });
  }
}

test("signatures cover raw requests, with timestamp fences and authenticated platform handshakes", async () => {
  const app = await fixture().run();
  try {
    const slack = { type: "url_verification", challenge: "slack-challenge" };
    expect(await (await post(app.url, "slack", slack)).json()).toEqual({
      challenge: "slack-challenge",
    });
    expect((await post(app.url, "slack", slack, { tamper: true })).status).toBe(401);
    expect((await post(app.url, "slack", slack, { timestamp: "1200000000" })).status).toBe(401);

    const ping = { type: 1, application_id: "100" };
    expect(await (await post(app.url, "discord", ping)).json()).toEqual({ type: 1 });
    expect((await post(app.url, "discord", ping, { tamper: true })).status).toBe(401);
    expect((await post(app.url, "discord", ping, { timestamp: "1200000000" })).status).toBe(401);
    expect((await post(app.url, "discord", { ...ping, application_id: "101" })).status).toBe(401);

    const challenge = {
      type: "url_verification",
      challenge: "feishu-challenge",
      token: verificationToken,
    };
    expect(await (await post(app.url, "feishu", challenge, { unsigned: true })).json()).toEqual({
      challenge: "feishu-challenge",
    });
    expect(await (await post(app.url, "feishu", feishuEncrypted(challenge))).json()).toEqual({
      challenge: "feishu-challenge",
    });
    expect(
      (await post(app.url, "feishu", { ...challenge, token: "wrong" }, { unsigned: true })).status,
    ).toBe(401);
    const event = feishuEncrypted(message("feishu", "hello", true) as object);
    expect((await post(app.url, "feishu", event)).status).toBe(200);
    expect((await post(app.url, "feishu", event, { tamper: true })).status).toBe(401);
    expect((await post(app.url, "feishu", event, { unsigned: true })).status).toBe(401);
    expect(
      (await fetch(new URL("/channels/telegram/webhook", app.url), { method: "POST" })).status,
    ).toBe(404);
  } finally {
    await app.close();
  }
});

test("platform-bound codes, guest forwarding, linked-only decisions and truncated review fences", async () => {
  const mock = fixture();
  const app = await mock.run();
  try {
    const owner = await login(app.url);
    const project = await owner.client.projects.create({
      workspaceId: owner.workspace.id,
      name: "Example",
      repoUrl: "https://example.test/repo.git",
      defaultBranch: "main",
    });
    const bot = await owner.client.bots.create({
      workspaceId: owner.workspace.id,
      name: "Runner",
      rolePrompt: "Private role instructions",
      defaultExecutor: "mock",
      defaultProjectId: project.id,
    });
    expect(await owner.client.channels.providers({ botId: bot.id })).toEqual([...providers]);
    const slackCode = await owner.client.channels.createLink({ botId: bot.id, provider: "slack" });
    await post(app.url, "discord", link("discord", slackCode.code));
    expect(await owner.client.channels.list({ botId: bot.id })).toHaveLength(0);
    expect((await post(app.url, "slack", link("slack", slackCode.code))).status).toBe(200);
    for (const provider of ["discord", "feishu"] as const) {
      const { code } = await owner.client.channels.createLink({ botId: bot.id, provider });
      expect((await post(app.url, provider, link(provider, code))).status).toBe(200);
    }
    const bindings = await owner.client.channels.list({ botId: bot.id });
    expect(bindings.map(({ provider }) => provider)).toEqual([...providers]);

    await post(app.url, "slack", message("slack", "ambient message", false, false));
    for (const provider of providers) {
      const update = message(provider, "Question from " + provider, false);
      await Promise.all([post(app.url, provider, update), post(app.url, provider, update)]);
    }
    expect(await app.db.select().from(runs).where(eq(runs.botId, bot.id))).toHaveLength(0);
    expect(
      (await owner.client.messages.list({ botId: bot.id })).map(({ kind, content }) => [
        kind,
        content,
      ]),
    ).toEqual(providers.map((provider) => ["external_question", "Question from " + provider]));
    await waitFor(
      () => app.db.select().from(channelOutbox),
      (rows) => rows.filter((row) => row.deliveredAt).length === 3,
      "all guest forwarding receipts",
    );
    const outbox = await app.db.select().from(channelOutbox);
    expect(new Set(outbox.map(({ bindingId }) => bindingId)).size).toBe(3);
    expect(
      outbox.every(({ text }) => text === "Your question was forwarded to the Workspace owner."),
    ).toBe(true);

    const linked = message("slack", "Authorized dispatch", true, false);
    await Promise.all([post(app.url, "slack", linked), post(app.url, "slack", linked)]);
    expect(await app.db.select().from(runs).where(eq(runs.botId, bot.id))).toHaveLength(1);
    const task = await owner.client.tasks.create({
      projectId: project.id,
      title: "Review",
      prompt: "Review",
    });
    async function approval(truncated: boolean) {
      return app.db.transaction(async (tx) => {
        const [run] = await tx
          .insert(runs)
          .values({
            taskId: task.id,
            botId: bot.id,
            status: "awaiting_review",
            executor: "mock",
            headSha: "a".repeat(40),
          })
          .returning();
        await tx
          .insert(artifacts)
          .values({ runId: run!.id, kind: "diff", content: "diff fixture", truncated });
        return (await openMergeApproval(tx, {
          run: run!,
          projectId: project.id,
          workspaceId: owner.workspace.id,
        }))!;
      });
    }
    async function cards(id: string) {
      await app.channels.flush();
      return waitFor(
        () =>
          app.db
            .select()
            .from(channelOutbox)
            .where(
              and(
                eq(channelOutbox.approvalId, id),
                eq(channelOutbox.eventKey, "approval:" + id + ":pending"),
              ),
            ),
        (rows) => rows.length === 3 && rows.every((row) => !!row.sentMessageId),
        "all approval cards",
      );
    }
    const pending = await approval(false);
    const sent = await cards(pending.id);
    for (const binding of bindings) {
      const id = sent.find(({ bindingId }) => bindingId === binding.id)!.sentMessageId!;
      expect(
        (
          await post(
            app.url,
            binding.provider as Provider,
            callback(binding.provider as Provider, id, pending.id, false),
          )
        ).status,
      ).toBe(200);
    }
    const [unchanged] = await app.db.select().from(approvals).where(eq(approvals.id, pending.id));
    expect(unchanged?.status).toBe("pending");
    expect(
      mock.calls.some(
        ({ method, body }) =>
          method.endsWith("chat.postEphemeral") && String(body.text).includes("Only the account"),
      ),
    ).toBe(true);
    const slackMid = sent.find(({ bindingId }) => bindingId === bindings[0]!.id)!.sentMessageId!;
    const valid = callback("slack", slackMid, pending.id, true, "reject");
    await Promise.all([post(app.url, "slack", valid), post(app.url, "slack", valid)]);
    const [rejected] = await app.db.select().from(approvals).where(eq(approvals.id, pending.id));
    expect(rejected?.status).toBe("rejected");

    const truncated = await approval(true);
    const rendered = await cards(truncated.id);
    for (const binding of bindings) {
      const provider = binding.provider as Provider;
      const id = rendered.find(({ bindingId }) => bindingId === binding.id)!.sentMessageId!;
      const response = await post(app.url, provider, callback(provider, id, truncated.id, true));
      expect(response.status).toBe(200);
      if (provider !== "slack") expect(await response.text()).toContain("diff is truncated");
    }
    const [stillPending] = await app.db
      .select()
      .from(approvals)
      .where(eq(approvals.id, truncated.id));
    expect(stillPending?.status).toBe("pending");
  } finally {
    await app.close();
  }
});

test("guest Cloud answers use a single question without private context and route only to the origin", async () => {
  const inputLog: BotTurnInput[] = [];
  const hooksLog: BotTurnHooks[] = [];
  const mock = fixture({
    start(input, hooks) {
      inputLog.push(input);
      hooksLog.push(hooks);
      return {
        steer: () => {
          throw new Error("Guest turn must not be steered");
        },
        result: Promise.resolve({ text: "Only the answer" }),
      };
    },
  });
  const app = await mock.run();
  try {
    const owner = await login(app.url);
    const bot = await owner.client.bots.create({
      workspaceId: owner.workspace.id,
      name: "Cloud",
      rolePrompt: "PRIVATE ROLE",
      runtimeMode: "cloud_pi",
      defaultExecutor: "mock",
    });
    await app.db
      .insert(messages)
      .values({ botId: bot.id, role: "user", kind: "text", content: "PRIVATE CHAT" });
    await app.db.insert(memories).values({
      botId: bot.id,
      workspaceId: owner.workspace.id,
      scope: "bot",
      content: "PRIVATE MEMORY",
    });
    for (const provider of providers) {
      const { code } = await owner.client.channels.createLink({ botId: bot.id, provider });
      await post(app.url, provider, link(provider, code));
    }
    const update = message("discord", "Current question", false);
    await Promise.all([post(app.url, "discord", update), post(app.url, "discord", update)]);
    await waitFor(
      () => app.db.select().from(cloudTurns),
      (rows) => rows[0]?.status === "complete",
      "guest Cloud turn complete",
    );
    await waitFor(
      () => app.db.select().from(channelOutbox),
      (rows) => !!rows[0]?.deliveredAt,
      "guest reply delivered",
    );
    expect(inputLog).toHaveLength(1);
    expect(inputLog[0]).toMatchObject({ readOnly: true, prompt: "Current question", history: [] });
    expect(JSON.stringify(inputLog[0])).not.toContain("PRIVATE");
    const [hooks] = hooksLog;
    expect(hooks?.mcpCatalog).toBeUndefined();
    expect(hooks?.mcpCall).toBeUndefined();
    expect(hooks?.spawnSubagent).toBeUndefined();
    expect(await hooks!.workspaceContext({ query: "private" }, AbortSignal.timeout(100))).toBe("");
    expect(
      await hooks!.dispatchRun(
        { prompt: "private", idempotencyKey: inputLog[0]!.turnId },
        AbortSignal.timeout(100),
      ),
    ).toEqual({ status: "rejected" });
    const outbox = await app.db.select().from(channelOutbox);
    expect(outbox).toHaveLength(1);
    expect(
      mock.calls
        .filter(({ body }) => [body.content, body.text].includes("Only the answer"))
        .map(({ platform }) => platform),
    ).toEqual(["discord"]);
    expect(await app.db.select().from(runs).where(eq(runs.botId, bot.id))).toHaveLength(0);
  } finally {
    await app.close();
  }
});

test("a blocked Discord delivery does not hold Slack or Feishu delivery", async () => {
  const mock = fixture();
  const app = await mock.run();
  const pause = Promise.withResolvers<void>();
  try {
    const owner = await login(app.url);
    const bot = await owner.client.bots.create({
      workspaceId: owner.workspace.id,
      name: "Mixed channels",
      rolePrompt: "Example",
      defaultExecutor: "mock",
    });
    for (const provider of providers) {
      const { code } = await owner.client.channels.createLink({ botId: bot.id, provider });
      await post(app.url, provider, link(provider, code));
    }
    mock.discord.gate = pause.promise;
    await app.db.transaction((tx) =>
      queueChannelReply(tx, {
        botId: bot.id,
        messageId: Bun.randomUUIDv7(),
        text: "Mixed platform message",
      }),
    );
    const delivery = app.channels.flush();
    const rows = await waitFor(
      () => app.db.select().from(channelOutbox),
      (rows) => rows.filter((row) => !!row.deliveredAt).length >= 2,
      "independent delivery",
    );
    const active = await owner.client.channels.list({ botId: bot.id });
    const discordId = active.find(({ provider }) => provider === "discord")?.id;
    expect(rows.find(({ bindingId }) => bindingId === discordId)?.deliveredAt).toBeNull();
    pause.resolve();
    await delivery;
    expect(
      (await app.db.select().from(channelOutbox)).every(({ deliveredAt }) => !!deliveredAt),
    ).toBe(true);
  } finally {
    pause.resolve();
    await app.close();
  }
});
