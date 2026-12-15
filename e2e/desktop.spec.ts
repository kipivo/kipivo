import { expect, test, type Page } from "@playwright/test";

// Exercise the generated TypeScript bindings at the WebView boundary. Go tests
// separately exercise the real bridges with disposable SQLite and HTTP fixtures.
async function installBridge(page: Page) {
  await page.addInitScript(() => {
    const threads: Array<{
      id: string;
      title: string;
      botId: string;
      pinnedAt?: string;
      selectionRevision: number;
      lastActivityAt: string;
    }> = ["Alpha", "Beta"].map((id) => ({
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
    let accepted = "";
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
    const workspaceCalls: string[] = [];
    Object.assign(window, { testCalls: calls, workspaceCalls });
    let pending = false;
    let saved = false;
    const account = { name: "Test", id: "one", email: "one@example.invalid" };
    const runtime = {
      on(name: string, listener: (value: unknown) => void) {
        const receive = (event: Event) => listener((event as CustomEvent).detail);
        window.addEventListener(name, receive);
        return () => window.removeEventListener(name, receive);
      },
      async callWith(method: string, args: unknown[]) {
        if (!/^(Desktop|Account)\./.test(method)) workspaceCalls.push(method);
        const first = args[0];
        if (method === "Desktop.OpenAtLogin") return localStorage.getItem("fixture-login") === "on";
        if (method === "Desktop.SetOpenAtLogin") {
          localStorage.setItem("fixture-login", first ? "on" : "off");
          return Boolean(first);
        }
        switch (method) {
          case "Account.AuthCapabilities":
            return {
              emailCodes: localStorage.getItem("mail") === "1",
              providers: localStorage.getItem("social") ? ["google", "github"] : [],
            };
          case "Account.SocialLogin": {
            if (localStorage.getItem("hold-oauth")) {
              await new Promise<void>((_, reject) =>
                Object.assign(window, {
                  cancelSocial: () => reject(Error("account.oauth_cancelled")),
                }),
              );
            }
            if (args[1] === account.id) {
              localStorage.setItem("linked", String(first));
              return {};
            }
            if (args[1] !== "") throw Error("wrong owner");
            localStorage.removeItem("signed-out");
            return { ...account, workspaceId: "one" };
          }
          case "Account.CancelSocialLogin":
            Reflect.get(window, "cancelSocial")?.();
            return;
          case "Account.UnlinkLoginMethod":
            if (first !== account.id || args[1] !== "link-id") throw Error("wrong link");
            localStorage.removeItem("linked");
            return;
          case "Account.LoginMethods": {
            if (first !== account.id) throw Error("wrong owner");
            const provider = localStorage.getItem("linked");
            return { password: true, accounts: provider ? [{ id: "link-id", provider }] : [] };
          }
          case "Account.EmailCode": {
            const action = first as { action: string; code?: string };
            if (action.action === "reset" || action.action === "verify") {
              if (action.code !== "123456") throw Error("invalid email code");
            }
            calls.push(action.action);
            return;
          }
          case "Account.CleanupPending":
            return localStorage.getItem("blocked") === "1";
          case "Account.RetryCredentialCleanup":
            localStorage.removeItem("blocked");
            return;
          case "Account.LoginSessions":
            return args[2]
              ? []
              : [
                  {
                    id: "remote",
                    current: false,
                    createdAt: "2026-01-01",
                    expiresAt: "2026-02-01",
                  },
                ];
          case "Schedules.NotificationsEnabled":
            return false;
          case "Schedules.TakeFocus":
            return "";
          case "Chat.PendingFileCount":
            return Number(localStorage.getItem("pending") ?? "0");
          case "Chat.RetryPendingFileCleanups":
            localStorage.removeItem("pending");
            return 0;
          case "Chat.LoadDraft":
            return localStorage.getItem("draft:" + String(first)) ?? "";
          case "Chat.SaveDraft":
            localStorage.setItem("draft:" + String(first), String(args[1]));
            return;
          case "Chat.PreviewContext":
            return {
              instructions: "Synthetic context",
              estimatedTokens: 25,
              window: 4096,
              retained: 1,
              omitted: 0,
            };
          case "Providers.ListModels":
            if (localStorage.getItem("key-locked"))
              throw Error("STORAGE_UNAVAILABLE: provider.keychain_locked");
            return ["custom", "other"];
          case "Desktop.Info":
            return { version: "test", arch: "arm64", platform: "darwin" };
          case "Desktop.SetTheme":
            return first;
          case "Chat.CreateConversation":
            localStorage.removeItem("fresh");
            return threads[0];
          case "Chat.ListConversations":
            if (localStorage.getItem("fresh")) return { items: [] };
            return {
              items: [...threads]
                .sort((a, b) => {
                  if (a.pinnedAt && !b.pinnedAt) return -1;
                  if (!a.pinnedAt && b.pinnedAt) return 1;
                  if (a.pinnedAt && b.pinnedAt) return b.pinnedAt.localeCompare(a.pinnedAt);
                  return 0;
                })
                .map((t) =>
                  active && t.id === "Alpha" ? { ...t, activeStatus: "waiting_approval" } : t,
                ),
            };
          case "Chat.SearchMessages": {
            const input = first as { query: string; botId?: string };
            calls.push("search:" + (input.botId ?? "") + ":" + input.query);
            return threads
              .filter((t) => !input.botId || t.botId === input.botId)
              .map((t) => ({
                messageId: "hit-" + t.id,
                conversationId: t.id,
                conversationTitle: t.title,
                botId: t.botId,
                role: "assistant",
                snippet: "Matched " + input.query + " in " + t.title,
                createdAt: t.lastActivityAt,
              }));
          }
          case "Chat.RenameConversation": {
            const input = first as { conversationId: string; title: string };
            const target = threads.find((t) => t.id === input.conversationId);
            if (!target) throw Error("chat.conversation_not_found");
            target.title = input.title.trim();
            return { ...target };
          }
          case "Chat.SetConversationPinned": {
            const input = first as { conversationId: string; pinned: boolean };
            const target = threads.find((t) => t.id === input.conversationId);
            if (!target) throw Error("chat.conversation_not_found");
            target.pinnedAt = input.pinned ? new Date().toISOString() : undefined;
            return { ...target };
          }
          case "Chat.BulkDeleteConversations": {
            const input = first as { conversationIds: string[] };
            const deletedIds: string[] = [];
            const skippedActiveIds: string[] = [];
            for (const id of input.conversationIds) {
              if (active && id === "Alpha") {
                skippedActiveIds.push(id);
                continue;
              }
              const idx = threads.findIndex((t) => t.id === id);
              if (idx >= 0) {
                threads.splice(idx, 1);
                deletedIds.push(id);
              }
            }
            return { deletedIds, skippedActiveIds };
          }
          case "Chat.GetConversation":
            return {
              conversation: threads.find((t) => t.id === first),
              cursorSeq: active && first === "Alpha" ? 2 : 0,
              selectedPath: localStorage.getItem("answer")
                ? [
                    {
                      id: "answer",
                      role: "assistant",
                      completionState: "complete",
                      producingRunId: "done",
                      parts: [{ kind: "text", content: localStorage.getItem("answer") }],
                    },
                  ]
                : [],
              activeRun:
                active && first === "Alpha"
                  ? { id: "live", status: "waiting_approval" }
                  : undefined,
              toolEvents: first === "Alpha" && (active || approved) ? events() : [],
            };
          case "Chat.StartRun": {
            const cmd = first as {
              conversationId: string;
              content: string;
              clientRequestId: string;
              webScope?: string;
              providerId: string;
              modelId: string;
              intent: string;
            };
            if (cmd.intent === "regenerate") {
              calls.push("retry:" + cmd.providerId + ":" + cmd.modelId);
              return "done";
            }
            if (
              !cmd.clientRequestId ||
              cmd.conversationId !== "Alpha" ||
              cmd.content !== "line 1\nline 2"
            )
              throw Error("wrong intent");
            calls.push(cmd.webScope ?? "send");
            if (calls.at(-1) === "") calls[calls.length - 1] = "send";
            active = true;
            accepted = cmd.clientRequestId;
            localStorage.removeItem("draft:Alpha");
            if (localStorage.getItem("drop")) throw Error("lost acknowledgment");
            return "live";
          }
          case "Chat.AcceptedRun":
            return args[1] === accepted ? "live" : "";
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
          case "Providers.SaveProvider": {
            const input = first as {
              id?: string;
              displayName: string;
              endpoint: string;
              apiKey: string;
            };
            if (input.id) {
              if (input.id !== "demo" || input.endpoint !== "https://example.invalid/v1")
                throw Error("wrong provider");
              localStorage.removeItem("key-missing");
            }
            if (!input.displayName || !input.apiKey) throw Error("incomplete provider");
            localStorage.setItem("connected", "1");
            return { id: "demo", displayName: "Demo", hasCredential: true };
          }
          case "Providers.ListProviders":
            if (localStorage.getItem("fresh") && !localStorage.getItem("connected"))
              return [{ id: "fixture", displayName: "Fixture", builtIn: true }];
            return [
              { id: "fixture", displayName: "Fixture", builtIn: true },
              {
                id: "demo",
                displayName: "Demo",
                endpoint: "https://example.invalid/v1",
                credentialUnavailable: !!localStorage.getItem("key-unavailable"),
                hasCredential:
                  !localStorage.getItem("key-missing") && !localStorage.getItem("key-unavailable"),
              },
            ];
          case "Providers.ResolveModelCapabilities":
            return {
              providerId: first,
              modelId: args[1],
              capabilityRevision: "text-fallback",
              capabilities: {
                contextWindow: 32768,
                maxOutputTokens: 4096,
                toolCalls: !!localStorage.getItem("tools"),
              },
            };
          case "Providers.InspectModel":
            if (localStorage.getItem("key-locked"))
              throw Error("STORAGE_UNAVAILABLE: provider.keychain_locked");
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
          case "Account.ServiceURL":
            return "http://127.0.0.1:3001";
          case "Account.SignIn":
          case "Account.SignUp":
            if (localStorage.getItem("deny-credential"))
              throw Error("STORAGE_UNAVAILABLE: account.session_save_failed");
            if (method === "Account.SignUp" && localStorage.getItem("duplicate"))
              throw Error("INVALID_CREDENTIALS: account.email_in_use");
            if (method === "Account.SignUp" && localStorage.getItem("mail"))
              throw Error("account.verify_email");
            if (localStorage.getItem("reject-login")) throw Error("account.invalid_credentials");
            localStorage.removeItem("signed-out");
            return account;
          case "Account.Session":
            if (localStorage.getItem("locked-keychain"))
              throw Error("STORAGE_UNAVAILABLE: account.session_read_failed");
            if (localStorage.getItem("offline")) throw Error("account.service_unavailable");
            if (localStorage.getItem("hold-session")) {
              await new Promise<void>((resolve) =>
                Object.assign(window, { releaseSession: resolve }),
              );
            }
            return localStorage.getItem("signed-out")
              ? null
              : { ...account, workspaceId: localStorage.getItem("owner") ?? "one" };
          case "Account.SignOut":
            localStorage.setItem("signed-out", "1");
            if (localStorage.getItem("fail-out")) {
              localStorage.setItem("blocked", "1");
              return { localRemoved: false, remoteRevoked: false, restartBlocked: true };
            }
            return { localRemoved: true, remoteRevoked: false };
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
  await page.route("**/api/auth/capabilities**", (route) =>
    route.fulfill({ json: { emailCodes: false } }),
  );
  await page.route("**/api/auth/get-session**", (route) => route.fulfill({ json: null }));
  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByLabel("密码")).toBeVisible();
  await expect(page.getByText("浏览器预览")).toBeVisible();
  for (const [width, height] of [
    [1000, 680],
    [480, 440],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expect(page.getByRole("heading", { name: "Kipivo", exact: true })).toBeVisible();
    await expect(page.getByRole("radio")).toHaveCount(3);
    await expect(page.locator('button[type="submit"]')).toBeInViewport();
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

test("E19 browser signs up, restores, signs out and logs back in through the local API", async ({
  page,
}) => {
  test.skip(process.env.KIPIVO_E2E_TEST_API !== "1", "Requires the isolated kipivo_test API");
  const email = crypto.randomUUID() + "@example.com";
  const password = crypto.randomUUID();
  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
  await page.getByRole("button", { name: "注册", exact: true }).click();
  await page.getByLabel("昵称").fill("Preview");
  const enterCredentials = async () => {
    await page.getByLabel("邮箱").fill(email);
    await page.getByLabel("密码").fill(password);
    await page.locator('button[type="submit"]').click();
    await expect(page.getByText("账号设置", { exact: true })).toBeVisible();
    await expect(page).toHaveURL("/");
    await expect(page.getByLabel("本地对话")).toHaveCount(0);
  };
  await enterCredentials();
  await page.reload();
  await page.getByText("账号设置", { exact: true }).click();
  await page.getByText("退出登录").click();
  await expect(page.getByLabel("密码")).toBeVisible();
  await page.reload();
  await enterCredentials();
});

test("E19 no workspace calls before session verification and successful login", async ({
  page,
}) => {
  await installBridge(page);
  await page.addInitScript(() => {
    localStorage.setItem("signed-out", "1");
    localStorage.setItem("hold-session", "1");
    localStorage.setItem("reject-login", "1");
  });
  await page.goto("/");
  await page.waitForFunction(() => typeof Reflect.get(window, "releaseSession") === "function");
  await expect(page.getByText("正在检查登录状态…")).toBeVisible();
  await expect(page.getByLabel("本地对话")).toHaveCount(0);
  expect(await page.evaluate(() => Reflect.get(window, "workspaceCalls"))).toEqual([]);
  await page.evaluate(() => {
    localStorage.removeItem("hold-session");
    Reflect.get(window, "releaseSession")();
  });
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByText("返回首页")).toHaveCount(0);
  if (process.env.KIPIVO_CAPTURE) await page.screenshot({ path: "test-results/login-gate.png" });
  await page.getByLabel("邮箱").fill("test@example.invalid");
  await page.getByLabel("密码").fill("test-secret");
  const submit = page.locator('button[type="submit"]');
  await submit.click();
  await expect(page.getByRole("alert")).toContainText("邮箱或密码不正确");
  expect(await page.evaluate(() => Reflect.get(window, "workspaceCalls"))).toEqual([]);
  await page.evaluate(() => localStorage.removeItem("reject-login"));
  await page.getByLabel("密码").fill("test-secret");
  await submit.click();
  await expect(page).toHaveURL("/");
  await expect(page.getByText("Alpha", { exact: true })).toBeVisible();
});

test("E19 an unavailable service cannot unlock a cold start, retry restores a valid session", async ({
  page,
}) => {
  await installBridge(page);
  await page.addInitScript(() => localStorage.setItem("offline", "1"));
  await page.goto("/");
  await expect(page.getByRole("alert")).toContainText("暂时无法验证");
  expect(await page.evaluate(() => Reflect.get(window, "workspaceCalls"))).toEqual([]);
  await page.evaluate(() => localStorage.removeItem("offline"));
  await page.getByText("重新检查登录状态").click();
  await expect(page.getByLabel("本地对话")).toBeVisible();
});

test("E19 a denied Keychain read keeps the workspace closed until retry", async ({ page }) => {
  await installBridge(page);
  await page.addInitScript(() => localStorage.setItem("locked-keychain", "1"));
  await page.goto("/");
  await expect(page.getByRole("alert")).toContainText("解锁钥匙串");
  expect(await page.evaluate(() => Reflect.get(window, "workspaceCalls"))).toEqual([]);
  await page.evaluate(() => localStorage.removeItem("locked-keychain"));
  await page.getByRole("button", { name: "重新检查登录状态", exact: true }).click();
  await expect(page.getByLabel("本地对话")).toBeVisible();
  await page.evaluate(() => {
    localStorage.setItem("locked-keychain", "1");
    window.dispatchEvent(new Event("focus"));
  });
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("alert")).toContainText("解锁钥匙串");
});

test("E19 a revoked session closes the workspace on focus", async ({ page }) => {
  await installBridge(page);
  await page.goto("/");
  await expect(page.getByText("Alpha", { exact: true })).toBeVisible();
  await page.evaluate(() => {
    localStorage.setItem("signed-out", "1");
    window.dispatchEvent(new Event("focus"));
  });
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByLabel("本地对话")).toHaveCount(0);
  await expect(page.getByRole("alert")).toContainText("登录已失效");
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
  page.once("dialog", (dialog) => dialog.dismiss());
  await remove.click();
  await expect(remove).toBeVisible();
  page.once("dialog", (dialog) => dialog.accept());
  await remove.click();
  await expect(remove).toHaveCount(0);
});

test("E19 sign out hides account-specific preferences", async ({ page }) => {
  await installBridge(page);
  await page.goto("/");
  await page.getByText("账号设置").click();
  await page.getByText("退出登录").click();
  await expect(page.getByLabel("云端偏好同步")).toHaveCount(0);
  await expect(page.getByText("one@example.invalid")).toHaveCount(0);
  await expect(page.locator('input[type="password"]')).toBeVisible();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByLabel("本地对话")).toHaveCount(0);
  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
  expect(await page.evaluate(() => Reflect.get(window, "workspaceCalls"))).toEqual([]);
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
  await page.getByText("账号设置").click();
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

test("E08/E10 draft persists across reload and the narrow drawer returns focus", async ({
  page,
}) => {
  await installBridge(page);
  await page.goto("/");
  await page.getByText("Alpha", { exact: true }).click();
  await page.getByLabel("消息输入框").fill("keep locally");
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("draft:Alpha")))
    .toBe("keep locally");
  await page.reload();
  await page.setViewportSize({ width: 480, height: 440 });
  const drawer = page.getByRole("button", { name: "打开会话列表" });
  await drawer.click();
  await page.keyboard.press("Escape");
  await expect(drawer).toBeFocused();
  await drawer.click();
  await page.getByRole("dialog").getByText("Alpha", { exact: true }).click();
  await expect(page.getByLabel("消息输入框")).toHaveValue("keep locally");
  await expect(page.getByRole("button", { name: "发送", exact: true })).toBeInViewport();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(480);
  if (process.env.KIPIVO_CAPTURE) await page.screenshot({ path: "test-results/narrow.png" });
});

test("E11 a background approval stays on its thread without resubmission", async ({ page }) => {
  await installBridge(page);
  await page.goto("/");
  await page.getByText("Alpha", { exact: true }).click();
  await page.getByLabel("消息输入框").fill("line 1\nline 2");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(page.getByLabel("工具调用记录")).toBeVisible();
  await page.getByText("Beta", { exact: true }).click();
  await expect(page.getByLabel("工具调用记录")).toHaveCount(0);
  await expect(page.getByRole("navigation").getByText("待批准")).toBeVisible();
  await page.getByText("Alpha", { exact: true }).click();
  await expect(page.getByLabel("工具调用记录")).toBeVisible();
  expect(await page.evaluate(() => Reflect.get(window, "testCalls"))).toEqual(["send"]);
});

test("E08 returning from the list restores the reading position", async ({ page }) => {
  await installBridge(page);
  await page.addInitScript(() => localStorage.setItem("answer", "A long answer.\n\n".repeat(140)));
  await page.goto("/");
  const open = () => page.getByText("Alpha", { exact: true }).click();
  await open();
  const history = page.getByRole("region", { name: "消息历史" });
  await expect(history.getByRole("paragraph")).toHaveCount(140);
  await history.evaluate((el) => {
    el.scrollTop = 143;
  });
  await expect(page.getByText("跳至最新")).toBeVisible();
  await page.getByText("返回列表").click();
  await open();
  await expect.poll(() => history.evaluate((el) => el.scrollTop)).toBe(143);
});

test("E09 discover a model and preview local context without starting a run", async ({ page }) => {
  await installBridge(page);
  await page.goto("/");
  await page.getByText("Alpha", { exact: true }).click();
  await page.getByRole("button", { name: "模型", exact: true }).click();
  await page.getByLabel("选择模型服务").selectOption("demo");
  await page.getByText("测试连接并获取模型").click();
  await page.getByLabel("服务模型列表").selectOption("other");
  await page.getByText("设为应用默认").click();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "上下文", exact: true }).click();
  await expect(page.getByText("Synthetic context")).toBeVisible();
  expect(await page.evaluate(() => Reflect.get(window, "testCalls"))).toEqual([]);
});

test("E12 offline Markdown renders code without loading remote media", async ({ page }) => {
  await installBridge(page);
  await page.addInitScript(() =>
    localStorage.setItem(
      "answer",
      "## 分析结果\n\n可以使用以下示例。\n\n\u0060\u0060\u0060ts\nconst value = 42;\n\u0060\u0060\u0060\n\n![远程图片](https://example.invalid/image.png)\n\n[invalid](javascript:alert(1))",
    ),
  );
  let external = 0;
  await page.route("https://example.invalid/**", (route) => {
    external++;
    return route.abort();
  });
  await page.goto("/");
  await page.getByText("Alpha", { exact: true }).click();
  await expect(page.getByRole("heading", { name: "分析结果" })).toBeVisible();
  await expect(page.locator("pre .hljs-keyword")).toHaveText("const");
  await expect(page.getByRole("link", { name: "invalid" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "复制" })).toBeVisible();
  expect(external).toBe(0);
  if (process.env.KIPIVO_CAPTURE) await page.screenshot({ path: "test-results/answer.png" });
});

test("E17 retry pending cleanup without deleting again", async ({ page }) => {
  await installBridge(page);
  await page.addInitScript(() => localStorage.setItem("pending", "1"));
  await page.goto("/");
  await expect(page.getByText(/份附件副本待清理/)).toBeVisible();
  await page.getByText("重试清理").click();
  await expect(page.getByText("重试清理")).toHaveCount(0);
});

test("E19 remote revocation and local recovery survive reload", async ({ page }) => {
  await installBridge(page);
  await page.addInitScript(() => localStorage.setItem("fail-out", "1"));
  await page.goto("/login");
  await page.getByText("查看登录会话").click();
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByText("远程退出").click();
  await expect(page.getByText("远程退出")).toHaveCount(0);
  await page.getByText("退出登录").click();
  await expect(page.getByText(/服务器会话未确认注销/)).toBeVisible();
  await page.reload();
  await page.getByText("重试清除本机凭据").click();
  await expect(page.getByText("重试清除本机凭据")).toHaveCount(0);
  await expect(page.getByLabel("云端偏好同步")).toHaveCount(0);
});

test("E10/E13 lost acknowledgment resolves once with the selected web scope", async ({ page }) => {
  await installBridge(page);
  await page.addInitScript(() => {
    localStorage.setItem("drop", "1");
    localStorage.setItem("tools", "1");
  });
  await page.goto("/");
  await page.getByText("Alpha", { exact: true }).click();
  const box = page.getByLabel("消息输入框");
  await box.fill("line 1\nline 2");
  await page.getByRole("button", { name: "本轮联网审批" }).click();
  await page.getByRole("button", { name: /本轮允许联网/ }).click();
  await box.press("Enter");
  await expect(box).toHaveValue("");
  await expect(page.getByRole("button", { name: "本轮联网审批" })).toHaveText(/请求批准/);
  await expect(page.getByRole("button", { name: "停止" })).toBeVisible();
  expect(await page.evaluate(() => Reflect.get(window, "testCalls"))).toEqual(["web"]);
});

test("E12 dismissing a retry sends nothing and confirming uses only the chosen model", async ({
  page,
}) => {
  await installBridge(page);
  await page.addInitScript(() => localStorage.setItem("answer", "synthetic"));
  await page.goto("/");
  await page.getByText("Alpha", { exact: true }).click();
  const retry = page.getByRole("button", { name: "重试生成" });
  await retry.click();
  await page.keyboard.press("Escape");
  expect(await page.evaluate(() => Reflect.get(window, "testCalls"))).toEqual([]);
  await retry.click();
  await page.getByLabel("重试服务").selectOption("demo");
  await page.getByLabel("重试模型").fill("custom");
  await page.getByText("生成新版本").click();
  await expect
    .poll(() => page.evaluate(() => Reflect.get(window, "testCalls")))
    .toEqual(["retry:demo:custom"]);
  await expect(page.getByRole("button", { name: "fixture-text" })).toBeVisible();
});

test("E09 first launch configures a model without sending a prompt and keeps defaults per account", async ({
  page,
}) => {
  await installBridge(page);
  await page.addInitScript(() => {
    if (!localStorage.getItem("connected")) localStorage.setItem("fresh", "1");
  });
  await page.goto("/");
  await page.getByRole("button", { name: "配置模型服务" }).click();
  await page.getByRole("button", { name: "自定义" }).click();
  await page.getByLabel("模型服务名称").fill("Test");
  await page.getByLabel("模型服务端点").fill("https://provider.example.invalid/v1");
  await page.getByLabel("API 密钥").fill(crypto.randomUUID());
  await page.getByText("保存并继续").click();
  const feedback = page.getByLabel("操作提示");
  await expect(feedback).toContainText("模型服务已保存");
  await page.getByText("测试连接并获取模型").click();
  await page.getByLabel("服务模型列表").selectOption("other");
  await page.getByText("设为默认并开始对话").click();
  await expect(feedback).toContainText("已保存应用默认模型");
  await expect(feedback.locator("[data-sonner-toast]")).toHaveCount(1);
  await expect(page.getByLabel("消息输入框")).toBeEnabled();
  await expect(page.getByRole("button", { name: "other", exact: true })).toBeVisible();
  expect(await page.evaluate(() => Reflect.get(window, "testCalls"))).toEqual([]);
  await page.reload();
  await expect(page.getByText("Test · other")).toBeVisible();
  await page.evaluate(() => localStorage.setItem("owner", "two"));
  await page.reload();
  await expect(page.getByText("Test · fixture-text")).toBeVisible();
});

test("E19 email verification and password recovery keep the native workspace locked", async ({
  page,
}) => {
  await installBridge(page);
  await page.addInitScript(() => {
    localStorage.setItem("mail", "1");
    localStorage.setItem("signed-out", "1");
  });
  await page.goto("/");
  await page.getByRole("button", { name: "注册", exact: true }).click();
  await page.getByLabel("昵称").fill("Test");
  await page.getByLabel("邮箱").fill("test@example.invalid");
  await page.getByLabel("密码").fill(crypto.randomUUID());
  await page.getByRole("button", { name: "创建账号" }).click();
  await page.getByLabel("验证码", { exact: true }).fill("123456");
  await page.getByRole("button", { name: "确认验证邮箱" }).click();
  await expect(page.getByText("邮箱已验证，请登录。")).toBeVisible();
  await page.getByText("忘记密码？").click();
  await page.getByRole("button", { name: "发送验证码" }).click();
  await page.getByLabel("验证码", { exact: true }).fill("000000");
  await page.getByLabel("新密码").fill(crypto.randomUUID());
  await page.getByRole("button", { name: "确认重置密码" }).click();
  await expect(page.getByRole("alert")).toContainText("验证码无效");
  await page.getByLabel("验证码", { exact: true }).fill("123456");
  await page.getByRole("button", { name: "确认重置密码" }).click();
  await expect(page.getByText("密码已更新，请使用新密码登录。")).toBeVisible();
  expect(await page.evaluate(() => Reflect.get(window, "testCalls"))).toEqual([
    "verify",
    "request-reset",
    "reset",
  ]);
  expect(await page.evaluate(() => Reflect.get(window, "workspaceCalls"))).toEqual([]);
});

test("E19 browser verification uses the same-origin OTP endpoints and requires a fresh login", async ({
  page,
}) => {
  const paths: string[] = [];
  await page.route("**/api/auth/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace("/api/auth/", "");
    if (path === "capabilities") return route.fulfill({ json: { emailCodes: true } });
    if (path === "get-session") return route.fulfill({ json: null });
    paths.push(path);
    if (path === "email-otp/verify-email")
      return route.fulfill({ json: { status: true, token: null } });
    return route.fulfill({ json: { success: true } });
  });
  await page.goto("/login");
  await page.getByRole("button", { name: "验证邮箱", exact: true }).click();
  await page.getByLabel("邮箱", { exact: true }).fill("sample@example.invalid");
  await page.getByRole("button", { name: "发送验证码" }).click();
  await page.getByLabel("验证码", { exact: true }).fill("123456");
  await page.getByRole("button", { name: "确认验证邮箱" }).click();
  await expect(page.getByText("邮箱已验证，请登录。")).toBeVisible();
  await page.getByText("忘记密码？").click();
  await page.getByRole("button", { name: "发送验证码" }).click();
  await page.getByLabel("验证码", { exact: true }).fill("123456");
  await page.getByLabel("新密码").fill(crypto.randomUUID());
  await page.getByRole("button", { name: "确认重置密码" }).click();
  await expect(page.getByText("密码已更新，请使用新密码登录。")).toBeVisible();
  await expect(page).toHaveURL(/\/login$/);
  expect(paths).toEqual([
    "email-otp/send-verification-otp",
    "email-otp/verify-email",
    "email-otp/request-password-reset",
    "email-otp/reset-password",
  ]);
});

test("E19 toast distinguishes saved accounts from failed local sessions without exposing credentials", async ({
  page,
}) => {
  await installBridge(page);
  await page.addInitScript(() => {
    localStorage.setItem("signed-out", "1");
    localStorage.setItem("deny-credential", "1");
  });
  await page.goto("/login");
  await page.getByRole("button", { name: "注册", exact: true }).click();
  await page.getByLabel("昵称").fill("Test");
  const email = "test@example.invalid";
  await page.getByLabel("邮箱").fill(email);
  const password = crypto.randomUUID();
  await page.getByLabel("密码").fill(password);
  const submit = page.locator('button[type="submit"]');
  await submit.click();
  const feedback = page.getByLabel("操作提示");
  await expect(feedback).toContainText("账号已创建，尚未登录");
  await expect(feedback).not.toContainText(email);
  await expect(feedback).not.toContainText(password);
  await expect(page.getByLabel("昵称")).toHaveCount(0);
  await expect(page.getByLabel("邮箱")).toHaveValue(email);
  await expect(page.getByLabel("密码")).toHaveValue("");
  await expect(page.getByRole("alert")).toContainText("钥匙串");
  await expect(page.locator("[data-sonner-toast]")).toHaveCSS("opacity", "1");
  if (process.env.KIPIVO_CAPTURE) await page.screenshot({ path: "test-results/toast.png" });
  await page.getByRole("button", { name: "关闭提示" }).click();
  await expect(feedback.getByText("账号已创建，尚未登录")).toHaveCount(0);
  await expect(page.getByRole("alert")).toContainText("钥匙串");
  expect(await page.evaluate(() => Reflect.get(window, "workspaceCalls"))).toEqual([]);
  await page.evaluate(() => localStorage.removeItem("deny-credential"));
  await page.getByLabel("密码").fill(password);
  await submit.click();
  await expect(page).toHaveURL("/");
  await expect(feedback).toContainText("已登录");
});

test("E19 repeated registration returns to login and keeps the address", async ({ page }) => {
  await installBridge(page);
  await page.addInitScript(() => {
    localStorage.setItem("signed-out", "1");
    localStorage.setItem("duplicate", "1");
  });
  await page.setViewportSize({ width: 480, height: 440 });
  await page.goto("/login");
  await page.getByRole("radio", { name: "深色" }).check({ force: true });
  await page.getByRole("button", { name: "注册", exact: true }).click();
  await page.getByLabel("昵称").fill("Test");
  await page.getByLabel("邮箱").fill("test@example.invalid");
  await page.getByLabel("密码").fill(crypto.randomUUID());
  await page.locator('button[type="submit"]').click();
  await expect(page.getByLabel("操作提示")).toContainText("该邮箱已注册");
  await expect(page.getByLabel("邮箱")).toHaveValue("test@example.invalid");
  await expect(page.getByLabel("昵称")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "关闭提示" })).toBeInViewport();
  await expect(page.locator("[data-sonner-toast]")).toHaveCSS("opacity", "1");
  if (process.env.KIPIVO_CAPTURE) await page.screenshot({ path: "test-results/toast-dark.png" });
  await expect(page.getByText("该邮箱已注册")).toHaveCount(0, { timeout: 8000 });
  await expect(page.getByRole("alert")).toContainText("使用已有账号");
});

test("E19 native OAuth can cancel, retry, link and confirm unlink", async ({ page }) => {
  await installBridge(page);
  await page.addInitScript(() => {
    localStorage.setItem("social", "1");
    localStorage.setItem("signed-out", "1");
    localStorage.setItem("hold-oauth", "1");
  });
  await page.setViewportSize({ width: 1000, height: 680 });
  await page.goto("/login");
  await expect(page).toHaveTitle("Kipivo");
  await expect(page.getByRole("heading", { name: "Kipivo", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "使用 GitHub 登录" })).toBeVisible();
  await expect(page.locator('button[type="submit"]')).toBeInViewport();
  await page.getByRole("button", { name: "使用 Google 登录" }).click();
  await expect(page.getByLabel("密码")).toBeDisabled();
  await page.getByRole("button", { name: "取消授权" }).click();
  await expect(page.getByRole("alert")).toContainText("已取消授权");
  expect(await page.evaluate(() => Reflect.get(window, "workspaceCalls"))).toEqual([]);
  await page.evaluate(() => localStorage.removeItem("hold-oauth"));
  await page.getByRole("button", { name: "使用 GitHub 登录" }).click();
  await expect(page.getByLabel("本地对话")).toBeVisible();
  await page.getByText("账号设置").click();
  await page.getByRole("button", { name: "绑定 Google", exact: true }).click();
  const unlink = page.getByRole("button", { name: "解绑 Google" });
  page.once("dialog", (d) => d.dismiss());
  await unlink.click();
  await expect(unlink).toBeVisible();
  page.once("dialog", (d) => d.accept());
  await unlink.click();
  await expect(page.getByRole("button", { name: "绑定 Google", exact: true })).toBeVisible();
});

for (const outcome of ["removed", "missing", "last"] as const) {
  test(`E19 web unlink (${outcome}) discards stale controls and retries only the list`, async ({
    page,
  }) => {
    const user = { id: "one", name: "Test", email: "one@example.invalid" };
    const google = { id: "link-id", provider: "google" };
    let writes = 0;
    let retry = false;
    await page.route("**/api/**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith("/get-session"))
        return route.fulfill({ json: { user, session: { userId: user.id } } });
      if (path.endsWith("/capabilities"))
        return route.fulfill({ json: { providers: ["google"], emailCodes: false } });
      if (path.endsWith("/methods/unlink")) {
        expect(route.request().postDataJSON()).toEqual({ id: google.id });
        writes++;
        return outcome === "removed"
          ? route.fulfill({ json: { removed: true } })
          : route.fulfill({ status: 409, json: { error: outcome } });
      }
      if (path.endsWith("/methods")) {
        if (writes && !retry) return route.fulfill({ status: 503, json: {} });
        const last = retry && outcome === "last";
        return route.fulfill({
          json: { password: !last, accounts: !retry || last ? [google] : [] },
        });
      }
      return route.fulfill({ json: { synced: false, theme: "system", revision: 0 } });
    });
    await page.goto("/login");
    const panel = page.getByRole("region", { name: "登录方式" });
    const unlink = panel.getByRole("button", { name: "解绑 Google" });
    page.once("dialog", (dialog) => dialog.accept());
    await unlink.click();
    const messages = {
      removed: "暂时无法获取登录方式",
      missing: "登录方式已变更",
      last: "保留至少一种",
    };
    await expect(panel.getByRole("alert")).toContainText(messages[outcome]);
    if (outcome === "removed")
      await expect(page.getByText("已解除绑定", { exact: true })).toBeVisible();
    await expect(unlink).toHaveCount(0);
    retry = true;
    await panel.getByRole("button", { name: "刷新登录方式" }).click();
    if (outcome === "last") await expect(panel.getByText("唯一登录方式")).toBeVisible();
    else
      await expect(panel.getByRole("button", { name: "绑定 Google", exact: true })).toBeVisible();
    expect(writes).toBe(1);
  });
}

test("E19 web only offers configured providers and preserves the recovery path", async ({
  page,
}) => {
  await page.route("**/api/auth/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/capabilities"))
      return route.fulfill({ json: { providers: ["github"], emailCodes: false } });
    if (path.endsWith("/sign-in/social")) {
      const input = route.request().postDataJSON();
      expect(input.provider).toBe("github");
      expect(input.callbackURL).toBe("http://127.0.0.1:5173/");
      return route.fulfill({
        json: { url: input.errorCallbackURL + "&error=account_not_linked", redirect: true },
      });
    }
    return route.fulfill({ json: null });
  });
  await page.goto("/login");
  await expect(page.getByRole("button", { name: "使用 GitHub 登录" })).toBeVisible();
  await expect(page.getByRole("button", { name: "使用 Google 登录" })).toHaveCount(0);
  await page.getByRole("button", { name: "使用 GitHub 登录" }).click();
  await expect(page.getByRole("alert")).toContainText("原方式登录");
  await expect(page.getByLabel("邮箱")).toBeEnabled();
});

test("E19 login capabilities can recover independently without clearing the form", async ({
  page,
}) => {
  let available = false;
  await page.route("**/api/auth/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/capabilities"))
      return available
        ? route.fulfill({ json: { providers: ["github"], emailCodes: true } })
        : route.fulfill({ status: 503, json: {} });
    return route.fulfill({ json: null });
  });
  await page.goto("/login");
  const retry = page.getByRole("button", { name: "登录方式加载失败，点击重试" });
  await expect(retry).toBeVisible();
  await page.getByLabel("邮箱").fill("test@example.invalid");
  available = true;
  await retry.click();
  await expect(page.getByRole("button", { name: "使用 GitHub 登录" })).toBeVisible();
  await expect(page.getByRole("button", { name: "忘记密码？" })).toBeVisible();
  await expect(page.getByLabel("邮箱", { exact: true })).toHaveValue("test@example.invalid");
  await expect(retry).toHaveCount(0);
});

test("E19 retrying session verification also restores the available login methods", async ({
  page,
}) => {
  let offline = true;
  await page.route("**/api/auth/**", async (route) => {
    if (offline) return route.fulfill({ status: 503, json: {} });
    if (new URL(route.request().url()).pathname.endsWith("/capabilities"))
      return route.fulfill({ json: { providers: ["google"], emailCodes: true } });
    return route.fulfill({ json: null });
  });
  await page.goto("/login");
  await expect(page.getByText("登录方式加载失败，点击重试")).toBeVisible();
  offline = false;
  await page.getByRole("button", { name: "重新检查登录状态" }).click();
  await expect(page.getByRole("button", { name: "使用 Google 登录" })).toBeVisible();
  await expect(page.getByRole("button", { name: "忘记密码？" })).toBeVisible();
});

test("E19 stale web sessions get a reauthentication prompt when linking", async ({ page }) => {
  const user = { id: "one", name: "Test", email: "one@example.invalid" };
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/get-session"))
      return route.fulfill({ json: { user, session: { userId: user.id } } });
    if (path.endsWith("/capabilities"))
      return route.fulfill({ json: { providers: ["github"], emailCodes: false } });
    if (path.endsWith("/methods")) return route.fulfill({ json: { password: true, accounts: [] } });
    if (path.endsWith("/link-social"))
      return route.fulfill({ status: 403, json: { code: "SESSION_NOT_FRESH" } });
    return route.fulfill({ json: { synced: false, theme: "system", revision: 0 } });
  });
  await page.goto("/login");
  const panel = page.getByRole("region", { name: "登录方式" });
  await panel.getByRole("button", { name: "绑定 GitHub" }).click();
  await expect(panel.getByRole("alert")).toContainText("请重新登录");
});

test("E20 global Cmd+K search palette, scope toggle, and workspace shortcuts", async ({ page }) => {
  await installBridge(page);
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Alpha", exact: true })).toBeVisible();

  // Cmd/Ctrl+K opens global search palette with recent conversations.
  await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog", { name: "全局搜索" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: /Alpha/ })).toBeVisible();

  // Typing queries all Bots by default, and toggling scope passes the current botId.
  const searchInput = dialog.getByLabel("全局搜索消息");
  await searchInput.fill("sqlite");
  await expect(dialog.getByText("Matched sqlite in Alpha")).toBeVisible();
  await dialog.getByRole("button", { name: "当前 Bot" }).click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { testCalls: string[] }).testCalls))
    .toEqual(expect.arrayContaining(["search::sqlite", "search:bot:sqlite"]));
  await expect(dialog.getByText("Matched sqlite in Beta")).toBeVisible();

  // ArrowDown + Enter opens Beta and closes the dialog.
  await searchInput.press("ArrowDown");
  await searchInput.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("heading", { name: "Beta" })).toBeVisible();

  // Ctrl+, opens model settings; Escape closes it.
  await page.keyboard.press("Control+,");
  const settings = page.getByRole("dialog", { name: "模型设置" });
  await expect(settings).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(settings).toBeHidden();

  // Ctrl+N creates/opens a new conversation (mock returns Alpha) and records both search scopes.
  await page.keyboard.press("Control+n");
  await expect(page.getByRole("heading", { name: "Alpha" })).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { testCalls: string[] }).testCalls))
    .toEqual(expect.arrayContaining(["search::sqlite", "search:bot:sqlite"]));
});

test("E21 conversation Markdown export downloads formatted markdown", async ({ page }) => {
  await installBridge(page);
  await page.addInitScript(() => localStorage.setItem("answer", "Exported reply body"));
  await page.goto("/");

  await page.getByRole("button", { name: "Alpha", exact: true }).click();
  await expect(page.getByText("Exported reply body")).toBeVisible();

  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "导出为 Markdown" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("Alpha.md");
  await expect(page.getByRole("button", { name: "导出为 Markdown" })).toContainText("已导出");

  const stream = await download.createReadStream();
  expect(stream).not.toBeNull();
  const chunks: Buffer[] = [];
  for await (const chunk of stream!) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const content = Buffer.concat(chunks).toString("utf8");
  expect(content).toContain("# Alpha");
  expect(content).toContain("Exported reply body");
});

test("E22 conversation inline rename, pinning order, and bulk cleanup", async ({ page }) => {
  await installBridge(page);
  await page.goto("/");

  const sidebar = page.locator("aside nav");
  await expect(sidebar.getByRole("button", { name: "Alpha", exact: true })).toBeVisible();
  await expect(sidebar.getByRole("button", { name: "Beta", exact: true })).toBeVisible();

  // Inline rename Alpha -> Renamed Alpha.
  const alphaRow = sidebar.locator("li").filter({ hasText: "Alpha" });
  await alphaRow.getByRole("button", { name: "重命名对话" }).click();
  const renameInput = sidebar.getByLabel("重命名对话标题");
  await renameInput.fill("Renamed Alpha");
  await renameInput.press("Enter");
  await expect(sidebar.getByRole("button", { name: "Renamed Alpha", exact: true })).toBeVisible();

  // Pin Beta so it floats to the top ahead of Renamed Alpha.
  const betaRow = sidebar.locator("li").filter({ hasText: "Beta" });
  await betaRow.getByRole("button", { name: "置顶对话" }).click();
  await expect(sidebar.locator("ul li").first()).toContainText("Beta");

  // Bulk manage: select unpinned only (Renamed Alpha) and delete it while keeping pinned Beta.
  await sidebar.getByRole("button", { name: "批量管理对话" }).click();
  await sidebar.getByRole("button", { name: "选未置顶" }).click();
  const deleteBtn = sidebar.getByRole("button", { name: "删除 (1)" });
  await expect(deleteBtn).toBeEnabled();

  page.once("dialog", (confirm) => void confirm.accept());
  await deleteBtn.click();

  await expect(sidebar.getByText("已清理 1 条对话。")).toBeVisible();
  await expect(sidebar.getByText("Renamed Alpha")).toHaveCount(0);
  await expect(sidebar.getByText("Beta")).toBeVisible();
});

test("E09 a listed key can become locked before discovery and recover on retry", async ({
  page,
}) => {
  await installBridge(page);
  await page.goto("/");
  await page.getByRole("button", { name: "模型", exact: true }).click();
  await page.getByLabel("选择模型服务").selectOption("demo");
  await page.getByLabel("模型名称").fill("custom");
  await page.evaluate(() => localStorage.setItem("key-locked", "1"));
  const discover = page.getByText("测试连接并获取模型");
  await discover.click();
  const locked = page.getByText("系统钥匙串已锁定，请解锁后重试。");
  await expect(locked).toBeVisible();
  await page.getByText(/模型能力 ·/).click();
  await page.getByText("从服务读取").click();
  await expect(locked).toHaveCount(2);
  await expect(page.getByText(/认证失败/)).toHaveCount(0);
  await page.evaluate(() => localStorage.removeItem("key-locked"));
  await discover.click();
  await expect(page.getByLabel("服务模型列表")).toBeVisible();
  await page.getByText("从服务读取").click();
  await expect(page.getByLabel("上下文窗口")).toHaveValue("65536");
  await expect(locked).toHaveCount(0);
});

test("E09 an unavailable key can be checked again without replacing it", async ({ page }) => {
  await installBridge(page);
  await page.addInitScript(() => localStorage.setItem("key-unavailable", "1"));
  await page.goto("/");
  await page.getByRole("button", { name: "模型", exact: true }).click();
  const retry = page.getByRole("button", { name: "重新检查密钥" });
  await expect(retry).toBeVisible();
  await expect(page.getByLabel("Demo 的新密钥")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "移除", exact: true })).toBeDisabled();
  await page.evaluate(() => localStorage.removeItem("key-unavailable"));
  await retry.click();
  await expect(retry).toHaveCount(0);
  await expect(page.getByLabel("Demo 的新密钥")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "移除", exact: true })).toBeEnabled();
  expect(await page.evaluate(() => Reflect.get(window, "workspaceCalls"))).not.toContain(
    "Providers.SaveProvider",
  );
});

test("E09 replacing a missing provider key keeps its configuration", async ({ page }) => {
  await installBridge(page);
  await page.addInitScript(() => localStorage.setItem("key-missing", "1"));
  await page.goto("/");
  await page.getByRole("button", { name: "模型", exact: true }).click();
  const input = page.getByLabel("Demo 的新密钥");
  await input.fill("fixture");
  await page.getByRole("button", { name: "更新密钥" }).click();
  await expect(input).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("key-missing"))).toBeNull();
});

test("login preference follows the tray and refreshes on focus", async ({ page }) => {
  await installBridge(page);
  await page.goto("/");
  await page.getByText("账号设置", { exact: true }).click();
  await page.getByRole("button", { name: "偏好设置" }).click();
  const control = page.getByRole("switch", { name: "登录时自动启动" });
  await expect(control).toBeEnabled();
  await expect(control).not.toBeChecked();
  await page.evaluate(() => {
    localStorage.setItem("fixture-login", "on");
    window.dispatchEvent(new CustomEvent("desktop:open-at-login", { detail: true }));
  });
  await expect(control).toBeChecked();
  await page.evaluate(() => {
    localStorage.setItem("fixture-login", "off");
    window.dispatchEvent(new Event("focus"));
  });
  await expect(control).not.toBeChecked();
  await control.click();
  await expect(control).toBeChecked();
});
