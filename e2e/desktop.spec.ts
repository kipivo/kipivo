import { expect, test, type Page } from "@playwright/test";

// Exercise the generated TypeScript bindings at the WebView boundary. Go tests
// separately exercise the real bridges with disposable SQLite and HTTP fixtures.
async function installBridge(page: Page) {
  await page.addInitScript(() => {
    const threads = ["Alpha", "Beta"].map((id) => ({
      id,
      title: id,
      botId: "bot",
      selectionRevision: 0,
      lastActivityAt: new Date().toISOString(),
    }));
    let cancelled = false;
    const bot = {
      id: "bot",
      name: "Test",
      isDefault: true,
      instructions: "",
      webSearch: false,
      fetchContent: false,
      scheduledWebSearch: false,
      scheduledFetchContent: false,
    };
    const attachments: { id: string; name: string }[] = [];
    let active = false;
    let approved = false;
    const events = () =>
      ["web_search", "fetch_content"].map((toolName, i) => ({
        runId: "live",
        seq: i + 1,
        kind: !approved && i === 1 ? "approval.required" : "tool.finished",
        payload: btoa(
          JSON.stringify({
            toolName,
            callId: "c" + i,
            capability: toolName,
            displaySummary: toolName,
            status: "completed",
            sources: i === 0 ? [{ id: "s", url: "https://example.com/", title: "Source" }] : [],
          }),
        ),
      }));
    const calls: string[] = [];
    Object.assign(window, { testCalls: calls });
    let pending = false;
    let saved = false;
    const account = { name: "Test", id: "one", email: "one@example.invalid" };
    const runtime = {
      on: () => () => {},
      async callWith(method: string, args: unknown[]) {
        const first = args[0];
        switch (method) {
          case "Desktop.Info":
            return { version: "test", arch: "arm64", platform: "darwin" };
          case "Desktop.SetTheme":
            return first;
          case "Chat.ListConversations":
            return { items: threads };
          case "Chat.GetConversation":
            return {
              conversation: threads.find((t) => t.id === first),
              cursorSeq: active ? 2 : 0,
              selectedPath: [],
              activeRun: active ? { id: "live", status: "waiting_approval" } : undefined,
              toolEvents: active || approved ? events() : [],
            };
          case "Chat.StartRun": {
            const cmd = first as {
              conversationId: string;
              content: string;
              clientRequestId: string;
            };
            if (
              !cmd.clientRequestId ||
              cmd.conversationId !== "Alpha" ||
              cmd.content !== "line 1\nline 2"
            )
              throw Error("wrong intent");
            calls.push("send");
            active = true;
            return "live";
          }
          case "Chat.ListRunEvents":
            return events();
          case "Chat.ResolveToolApproval": {
            const cmd = first as {
              runId: string;
              callId: string;
              choice: string;
              capabilities: string[];
            };
            if (
              cmd.runId !== "live" ||
              cmd.callId !== "c1" ||
              !cmd.capabilities.includes("fetch_content")
            )
              throw Error("wrong call");
            calls.push(cmd.choice);
            approved = true;
            active = false;
            return;
          }
          case "Chat.AddTextAttachment": {
            const cmd = first as { conversationId: string; name: string };
            if (cmd.conversationId !== "Alpha") throw Error("wrong thread");
            const item = { id: "file", name: cmd.name };
            attachments.push(item);
            return item;
          }
          case "Chat.DeleteAttachment":
            if (first !== "Alpha" || args[1] !== "file") throw Error("wrong file");
            attachments.length = 0;
            return;
          case "Chat.ListAttachments":
            return [...attachments];
          case "Bots.ListBots":
            return [{ ...bot }];
          case "Bots.ListMemories":
            return [];
          case "Bots.SetBotWebPermission":
          case "Bots.SetBotScheduledWebPermission": {
            const cmd = first as { botId: string; capability: string; enabled: boolean };
            if (cmd.botId !== "bot" || cmd.capability !== "web_search") throw Error("wrong grant");
            if (method === "Bots.SetBotWebPermission") bot.webSearch = cmd.enabled;
            else bot.scheduledWebSearch = cmd.enabled;
            return { ...bot };
          }
          case "Permissions.GetDefaultBotWebPermissions":
            return { botId: "bot", webSearch: false, fetchContent: false };
          case "Providers.ListProviders":
            return [
              { id: "fixture", displayName: "Fixture", builtIn: true },
              { id: "demo", displayName: "Demo", hasCredential: true },
            ];
          case "Providers.ResolveModelCapabilities":
            return {
              providerId: first,
              modelId: args[1],
              capabilityRevision: "text-fallback",
              capabilities: { contextWindow: 32768, maxOutputTokens: 4096, toolCalls: false },
            };
          case "Providers.InspectModel":
            return { contextWindow: 65536, maxOutputTokens: 8192, toolCalls: true };
          case "Providers.SaveModelSettings": {
            const m = first as {
              providerId: string;
              modelId: string;
              toolCalls: boolean;
              contextWindow: number;
            };
            if (
              m.modelId !== "custom" ||
              m.providerId !== "demo" ||
              m.contextWindow !== 65536 ||
              !m.toolCalls
            )
              throw Error("wrong model");
            return { ...m, capabilities: m, capabilityRevision: "configured" };
          }
          case "Schedules.ListSchedules":
            return [
              { id: "s1", name: "Daily", enabled: true, cronExpr: "* * * * *", timezone: "UTC" },
            ];
          case "Schedules.ListOccurrences":
            return [
              {
                id: "once",
                scheduleId: "s1",
                runId: "run",
                status: cancelled ? "cancelled" : "running",
                scheduledFor: new Date().toISOString(),
              },
            ];
          case "Schedules.CancelOccurrenceRun":
            if (first !== "once" || args[1] !== "run") throw Error("wrong occurrence");
            cancelled = true;
            return;
          case "Account.Session":
            return account;
          case "Account.SignOut":
            return;
          case "Account.SyncPreferences": {
            const cmd = first as {
              action: string;
              accountId: string;
              operationId?: string;
              expectedRevision: number;
              theme?: string;
            };
            if (cmd.accountId !== account.id) throw Error("wrong account");
            if (cmd.action === "put" && cmd.theme === "dark") pending = true;
            if (cmd.action === "local" && cmd.operationId === "op" && cmd.expectedRevision === 2) {
              saved = true;
              pending = false;
            }
            return {
              offline: pending && cmd.action === "put",
              pending: pending ? { operationId: "op", kind: "put", theme: "dark" } : undefined,
              conflict: pending && cmd.action === "refresh",
              confirmed: saved
                ? { synced: true, theme: "dark", revision: 3 }
                : { synced: true, theme: "light", revision: 2 },
            };
          }
          default:
            throw Error("Unexpected bridge method " + method);
        }
      },
    };
    Object.assign(window, { mygo: runtime });
  });
}

test("E01/E04 browser preview persists appearance without the bridge", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("浏览器预览")).toBeVisible();
  for (const [width, height] of [
    [1000, 680],
    [480, 440],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expect(page.getByRole("heading", { name: "Kipivo Next" })).toBeVisible();
    await expect(page.getByRole("radio")).toHaveCount(3);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
  }
  await expect(page.getByLabel("本地对话")).toHaveCount(0);
  await page.getByRole("radio", { name: "深色" }).check({ force: true });
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.getByRole("radio", { name: "深色" })).toBeChecked();
});

test("E08 navigate without mixing drafts", async ({ page }) => {
  await installBridge(page);
  await page.goto("/");
  const box = page.getByLabel("消息输入框");
  await page.getByText("Alpha", { exact: true }).click();
  await box.fill("first");
  await page.getByText("返回列表").click();
  await page.getByText("Beta", { exact: true }).click();
  await expect(box).toHaveValue("");
  await box.fill("second");
  await page.getByText("返回列表").click();
  await page.getByText("Alpha", { exact: true }).click();
  await expect(box).toHaveValue("first");
});

test("E09 review model metadata and persist the exact selection", async ({ page }) => {
  await installBridge(page);
  await page.goto("/");
  await page.getByRole("button", { name: "模型", exact: true }).click();
  await page.getByLabel("选择模型服务").selectOption("demo");
  await page.getByLabel("模型名称").fill("custom");
  await page.getByText(/模型能力 ·/).click();
  await page.getByText("从服务读取").click();
  await expect(page.getByLabel("上下文窗口")).toHaveValue("65536");
  await expect(page.getByLabel("支持工具调用")).toBeChecked();
  await page.getByText("保存模型设置").click();
  await expect(page.getByText(/已保存，新对话/)).toBeVisible();
});

for (const [label, choice] of [
  ["本轮允许", "allow_run"],
  ["仅允许此次", "allow_once"],
] as const) {
  test("E10/E13/E14/E16 submit once and approve " + choice, async ({ page }) => {
    await installBridge(page);
    await page.goto("/");
    await page.getByText("Alpha", { exact: true }).click();
    const box = page.getByLabel("消息输入框");
    await box.fill("line 1");
    await box.dispatchEvent("keydown", { key: "Enter", isComposing: true });
    await box.press("Shift+Enter");
    await box.pressSequentially("line 2");
    await box.press("Enter");
    const timeline = page.getByLabel("工具调用记录");
    await expect(timeline.locator(":scope > li")).toHaveCount(2);
    await expect(timeline.locator(":scope > li").first()).toContainText("网页搜索");
    await expect(timeline.getByRole("link", { name: "Source" })).toHaveAttribute(
      "href",
      "https://example.com/",
    );
    await timeline.getByText(label).click();
    await expect
      .poll(() => page.evaluate(() => Reflect.get(window, "testCalls")))
      .toEqual(["send", choice]);
  });
}

test("E15 chat and scheduled grants can be changed independently", async ({ page }) => {
  await installBridge(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Bot · Test" }).click();
  const interactive = page.getByRole("checkbox", {
    name: "自动允许网页搜索（web_search）",
    exact: true,
  });
  const scheduled = page.getByRole("checkbox", { name: /定时任务允许网页搜索/ });
  await interactive.check();
  await expect(scheduled).not.toBeChecked();
  await scheduled.check();
  await interactive.uncheck();
  await expect(scheduled).toBeChecked();
  await expect(interactive).not.toBeChecked();
});

test("E17 remove an imported text attachment", async ({ page }) => {
  await installBridge(page);
  await page.goto("/");
  await page.getByText("Alpha", { exact: true }).click();
  await page.locator('input[type="file"]').setInputFiles({
    name: "sample.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("synthetic"),
  });
  const remove = page.getByLabel("移除附件 sample.txt");
  await remove.click();
  await expect(remove).toHaveCount(0);
});

test("E19 sign out hides account-specific preferences", async ({ page }) => {
  await installBridge(page);
  await page.goto("/");
  await page.getByText("账号登录").click();
  await page.getByText("退出登录").click();
  await expect(page.getByLabel("云端偏好同步")).toHaveCount(0);
  await expect(page.getByText("one@example.invalid")).toHaveCount(0);
  await expect(page.locator('input[type="password"]')).toBeVisible();
});

test("E18 cancel the running occurrence without pausing its schedule", async ({ page }) => {
  await installBridge(page);
  await page.goto("/");
  await page.getByRole("button", { name: "定时", exact: true }).click();
  await page.getByText("最近记录 · 执行中").click();
  await page.getByText("取消本次执行").click();
  await expect(page.getByText("最近记录 · 已取消")).toBeVisible();
  await expect(page.getByText("暂停", { exact: true })).toBeEnabled();
});

test("E20 show pending changes, resolve a conflict and explicitly apply the theme", async ({
  page,
}) => {
  await installBridge(page);
  await page.goto("/");
  await page.getByText("账号登录").click();
  await page.getByLabel("选择要同步的外观主题").selectOption("dark");
  await page.getByRole("button", { name: "同步", exact: true }).click();
  await expect(page.getByText("待同步", { exact: true })).toBeVisible();
  await page.getByText("重试同步").click();
  await expect(page.getByText("云端 · 浅色 · v2")).toBeVisible();
  await page.getByText("使用本机更改").click();
  await expect(page.getByText("已同步 · v3")).toBeVisible();
  await page.getByText("应用云端主题").click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
});
