import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tailwind from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { voidmix } from "@voidmix/ui/vite";
import { chromium, webkit } from "playwright";
import { build, preview } from "vite";

let server, directory;
before(async () => {
  directory = await mkdtemp(join(tmpdir(), "kipivo-composer-"));
  const config = {
    configFile: false,
    root: import.meta.dirname,
    cacheDir: join(directory, "cache"),
    build: { outDir: join(directory, "dist") },
    logLevel: "error",
  };
  await build({ ...config, plugins: [voidmix(), tailwind(), react()] });
  server = await preview({ ...config, preview: { host: "127.0.0.1", port: 0 } });
});
after(async () => {
  await server?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});

for (const engine of [chromium, webkit]) {
  test(engine.name(), async (t) => {
    const browser = await engine.launch();
    t.after(() => browser.close());
    const url = server.resolvedUrls.local[0];
    async function open(t, query = "") {
      const ctx = await browser.newContext();
      ctx.setDefaultTimeout(10000);
      const errors = [];
      ctx.on("weberror", (event) =>
        errors.push(event.error().name || event.error().message || "Unknown browser error"),
      );
      t.after(async () => {
        await ctx.close();
        assert.deepEqual(errors, []);
      });
      const page = await ctx.newPage();
      await page.goto(url + query);
      const area = page.locator("textarea").last();
      const picker = page.getByRole("combobox", { name: "对话模型" });
      const button = (name) => page.getByRole("button", { name, exact: true });
      const activate = (locator) => (engine === webkit ? locator.press("Enter") : locator.click());
      const click = (name) => activate(button(name));
      const allFolders = async () => {
        await activate(page.locator("summary").filter({ hasText: "目录范围" }));
        await click("全部文件夹");
      };
      if (!/^\?(extensions|settings|workbench|setup|login)/.test(query)) await area.waitFor();
      return { page, ctx, area, picker, button, activate, click, allFolders };
    }

    await t.test(
      "Bot extension grants and one-shot approval show the submitted arguments and sources",
      async (t) => {
        const { page, click } = await open(t, "?extensions&en");
        await page.getByRole("checkbox", { name: /web_search/ }).check();
        await page.getByRole("checkbox", { name: /scheduled chat/ }).check();
        await click("Save permissions");
        await page.getByText(/Enabled/).waitFor();
        await page.getByText(/pi docs/).waitFor();
        await click("Allow once");
        await page.getByText("https://example.com/guide").waitFor();
        const [grant, decision] = await page.evaluate(() => window.reqs);
        assert.deepEqual(grant.allowed, ["web_search"]);
        assert.equal(grant.scheduled, true);
        assert.equal(decision.approve, true);
        assert.equal(decision.digest, "a".repeat(64));
        assert.equal(await page.getByText(/pi docs/).count(), 0);
      },
    );
    await t.test(
      "sign-in stays gated and dismissing registration clears credentials",
      async (t) => {
        const { page, click, button, activate } = await open(t, "?login");
        await page.setViewportSize({ width: 960, height: 640 });
        const dialog = page.getByRole("dialog");
        await dialog.getByRole("heading", { name: "登录 Kipivo" }).waitFor();
        await page.getByLabel("邮箱", { exact: true }).fill("local@example.test");
        await click("注册");
        await dialog.getByLabel("姓名").fill("Local");
        await dialog.getByLabel("密码", { exact: true }).fill("discard-on-close");
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
        assert.equal(await page.locator("textarea").count(), 0);
        await click("登录");
        await button("在浏览器中登录").waitFor();
        assert.equal(await dialog.getByLabel("邮箱", { exact: true }).inputValue(), "");
        assert.equal(await dialog.getByLabel("密码", { exact: true }).inputValue(), "");
        await activate(dialog.getByRole("combobox", { name: "语言" }));
        await activate(page.getByRole("option", { name: "English" }));
        await dialog.getByRole("heading", { name: "Sign in to Kipivo" }).waitFor();
        assert.ok(await dialog.evaluate((el) => el.scrollHeight <= el.clientHeight));
      },
    );

    await t.test(
      "closing browser sign-in cancels the native callback, including a late start",
      async (t) => {
        const { page, click } = await open(t, "?login&native");
        await page.evaluate(() => {
          window.__TAURI_INTERNALS__ = {
            invoke: async (command, args) => {
              if (command === "kipivo_begin_oauth_loopback") {
                return new Promise((resolve) => {
                  window.started = () =>
                    resolve({
                      callbackId: "first",
                      redirectUri: "http://127.0.0.1:49200/auth/callback",
                    });
                });
              }
              if (command === "kipivo_cancel_oauth_loopback") window.reqs.push(args.callbackId);
              else window.reqs.push(command);
            },
          };
        });
        await click("在浏览器中登录");
        await page.waitForFunction(() => !!window.started);
        await page.keyboard.press("Escape");
        await page.getByRole("dialog").waitFor({ state: "hidden" });
        await page.evaluate(() => window.started());
        await page.waitForFunction(() => window.reqs.length > 0);
        assert.deepEqual(await page.evaluate(() => window.reqs), ["first"]);
      },
    );

    await t.test(
      "single reminders show the approved text and arrive without clearing a draft",
      async (t) => {
        const { page, click, area } = await open(t, "?reminder");
        await page.getByText("确认后 2 分钟发送一次").waitFor();
        await area.fill("draft stays");
        assert.deepEqual(await page.evaluate(() => window.reqs), []);
        await click("确认启用");
        await page
          .getByRole("button", { name: "确认启用", exact: true })
          .waitFor({ state: "hidden" });
        assert.deepEqual(await page.evaluate(() => window.reqs), [
          {
            workspaceId: "ws1",
            botId: "bot1",
            id: "single",
            version: 3,
            action: "enable",
            confirmDigest: "d".repeat(64),
          },
        ]);
        await page.evaluate(() => {
          window.reminderDelivered = true;
          window.dispatchEvent(new Event("focus"));
        });
        await page.getByText("定时消息 · ⏱ Single reminder").waitFor();
        assert.equal(await page.getByText("hello", { exact: true }).count(), 1);
        assert.equal(await area.inputValue(), "draft stays");
      },
    );
    await t.test(
      "delayed queries show execution details and require automation review",
      async (t) => {
        const { page } = await open(t, "?reminder&query");
        await page.getByText("确认后 2 分钟执行一次").waitFor();
        await page.getByText("查询当前时间", { exact: true }).waitFor();
        await page.getByText(/到时由 test-model 执行任务/).waitFor();
        assert.equal(await page.getByRole("button", { name: "确认启用", exact: true }).count(), 0);
        assert.deepEqual(await page.evaluate(() => window.reqs), []);
      },
    );
    await t.test(
      "a skipped query explains the pause without silently requesting approval",
      async (t) => {
        const { page } = await open(t, "?reminder&query&paused");
        const alert = page.getByRole("alert").filter({ hasText: "目标或配置已变更" });
        await alert.waitFor();
        assert.match(await alert.innerText(), /汇率查询 · Beta · 已暂停/);
        assert.match(await alert.innerText(), /更新草稿/);
        assert.deepEqual(await page.evaluate(() => window.reqs), []);
      },
    );
    await t.test("a claimed query remains visible until a result or failure arrives", async (t) => {
      const { page } = await open(t, "?reminder&query&running");
      await page.getByText(/运行中 · 汇率查询 · Beta/).waitFor();
      await page.evaluate(() => {
        window.queryFailed = true;
        window.dispatchEvent(new Event("focus"));
      });
      await page.getByText(/没有收到回复/).waitFor();
      assert.equal(await page.getByText(/运行中 · 汇率查询/).count(), 0);
      await page.evaluate(() => {
        window.reminderDelivered = true;
        window.dispatchEvent(new Event("focus"));
      });
      await page.getByText("定时消息 · ⏱ Single reminder").waitFor();
      assert.equal(await page.getByText(/没有收到回复/).count(), 0);
    });
    await t.test("first-run dismissal never exposes the workspace", async (t) => {
      const { page, click } = await open(t, "?setup");
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("heading", { name: "设置向导" }).waitFor();
      await click("设置工作区");
      await dialog.getByLabel("工作区名称").fill("local workspace");
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      assert.equal(await page.locator("textarea").count(), 0);
      await click("继续设置");
      assert.equal(await dialog.getByLabel("工作区名称").inputValue(), "local workspace");
    });

    await t.test(
      "account, pairing and setup preserve the current chat and confirm sign-out",
      async (t) => {
        const { page, click, area, button, activate } = await open(t, "?shell");
        await page.setViewportSize({ width: 960, height: 640 });
        const header = page.locator("header").first();
        assert.doesNotMatch(await header.innerText(), /Morgan|morgan@|退出登录|设置向导/);
        assert.ok(
          await header.evaluate((el) => el.offsetHeight <= 56 && el.scrollWidth <= el.clientWidth),
        );
        await area.fill("unsent");
        const dialog = page.getByRole("dialog");
        const action = (name) => activate(dialog.getByRole("button", { name, exact: true }));
        await click("账户");
        await dialog.getByText("morgan@example.test").waitFor();
        await action("退出登录");
        await action("取消");
        assert.equal(await page.evaluate(() => window.reqs.length), 0);
        await action("配对码");
        await action("账户");
        await action("设置向导");
        await dialog.getByRole("heading", { name: "设置向导" }).waitFor();
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
        assert.equal(await area.inputValue(), "unsent");
        await click("设置与配对");
        await dialog.getByText("密钥已就绪").waitFor();
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
        await button("账户").waitFor();
        assert.equal(await area.inputValue(), "unsent");
        await click("账户");
        await action("退出登录");
        await action("确认退出");
        assert.deepEqual(await page.evaluate(() => window.reqs), ["signOut"]);
      },
    );

    for (const floating of [false, true]) {
      await t.test(`RTL reply in ${floating ? "float" : "main"}`, async (t) => {
        const { page, area } = await open(t, floating ? "?float" : "");
        await area.fill("كيف هو الطقس في القاهرة؟");
        await area.press("Enter");
        await page.waitForFunction(() => window.reqs.length > 0);
        await page.evaluate(() => window.reply(null, "Alpha", "الطقس في القاهرة"));
        const reply = page.getByText("الطقس في القاهرة", { exact: true }).last();
        await reply.waitFor();
        assert.equal(await reply.evaluate((el) => getComputedStyle(el).direction), "rtl");
      });
      await t.test(`live reply before completion in ${floating ? "float" : "main"}`, async (t) => {
        const { page, area, button, activate } = await open(
          t,
          floating ? "?float&stream" : "?stream",
        );
        await page.setViewportSize(
          floating ? { width: 448, height: 552 } : { width: 960, height: 640 },
        );
        if (!floating) {
          const tools = page.getByRole("combobox", { name: "更多工具" });
          await activate(tools);
          await activate(page.getByRole("option", { name: "用量", exact: true }));
          await page.getByRole("heading", { name: "Local Bot · 用量" }).waitFor();
          await activate(button("对话"));
          await area.waitFor();
        }
        await page.clock.install();
        await area.fill("stream fixture");
        await area.press("Enter");
        await page.waitForFunction(() => window.emitText && window.reqs.length);
        const { requestId, surface, afterLength } = await page.evaluate(() => window.progressRead);
        assert.equal(requestId, await page.evaluate(() => window.reqs[0].requestId));
        assert.equal(await page.evaluate(() => window.reqs[0].uiLocale), "zh-CN");
        assert.equal(surface, floating ? "float" : "main");
        assert.equal(afterLength, 0);
        await page.getByText("等待回复", { exact: true }).waitFor();
        if (floating) assert.ok(await area.isHidden());
        await page.clock.fastForward(8100);
        const slow = page.getByText(/还在等待首段回复/);
        await slow.waitFor();
        await page.evaluate(() => window.emitText("第一段"));
        await page.getByText("第一段", { exact: true }).waitFor();
        await slow.waitFor({ state: "detached" });
        await page.waitForFunction(() => window.progressRead.afterLength === 3);
        await page.evaluate(() => window.emitText("第一段和第二段"));
        const partial = page.getByText("第一段和第二段", { exact: true });
        await partial.waitFor();
        const atBottom = () =>
          page.waitForFunction(() => {
            const log = document.querySelector('[role="log"]');
            return log.scrollHeight - log.scrollTop - log.clientHeight < 3;
          });
        await atBottom();
        await page.getByText("正在回答", { exact: true }).waitFor();
        await page.waitForFunction(() => window.progressRead.afterLength === 7);
        await page.evaluate(() =>
          window.emitText("第一段和第二段\n\n" + "更多内容。\n\n".repeat(25)),
        );
        await page.getByText("更多内容。", { exact: true }).last().waitFor();
        await atBottom();
        await page.clock.fastForward(8100);
        const stalled = page.getByText(/没有新内容/);
        await stalled.waitFor();
        await atBottom();
        assert.ok(
          await stalled.evaluate((hint) => {
            const bounds = hint.closest('[role="log"]').getBoundingClientRect();
            const rect = hint.getBoundingClientRect();
            return rect.top >= bounds.top && rect.bottom <= bounds.bottom + 1;
          }),
        );
        const log = page.getByRole("log");
        await log.evaluate(
          (node) =>
            new Promise((resolve) => {
              node.addEventListener("scroll", () => resolve(), { once: true });
              node.scrollTop = 0;
            }),
        );
        await page.waitForFunction(() => window.progressRead.afterLength > 7);
        await page.evaluate(() =>
          window.emitText("第一段和第二段\n\n" + "更多内容。\n\n".repeat(25) + "恢复输出"),
        );
        await page.getByText("恢复输出", { exact: true }).waitFor();
        await stalled.waitFor({ state: "detached" });
        await log.evaluate(
          () =>
            new Promise((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
            ),
        );
        assert.equal(await log.evaluate((node) => node.scrollTop), 0);
        assert.ok(await button("停止回答").isEnabled());
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await page.evaluate(() => window.reply());
        await area.waitFor();
        await button("发送").waitFor();
        assert.equal(await page.evaluate(() => window.reqs.length), 1);
      });
    }
    for (const floating of [false, true]) {
      await t.test(
        `retry, opt-in backup and timing in ${floating ? "float" : "main"}`,
        async (t) => {
          const { page, area, activate, button } = await open(
            t,
            floating ? "?float&stream" : "?stream",
          );
          await page.setViewportSize(
            floating ? { width: 448, height: 552 } : { width: 960, height: 640 },
          );
          const backup = page.getByRole("combobox", { name: "备用模型", exact: true });
          await area.fill("keep this question");
          if (!floating) await activate(page.locator("summary").filter({ hasText: "对话选项" }));
          await activate(backup);
          await activate(page.getByRole("option", { name: /Beta/ }));
          await page.getByText(/两次调用都可能计费/).waitFor();
          await area.press("Enter");
          await page.waitForFunction(() => window.reqs.length === 1);
          const first = await page.evaluate(() => window.reqs[0]);
          assert.equal(first.modelProfile, "Alpha");
          assert.deepEqual(first.fallback, { modelProfile: "Beta", modelRevision: "b".repeat(64) });
          await page.evaluate(() => window.reply("BOT_MODEL_BUSY"));
          await button("重试本条消息").waitFor();
          assert.equal(await area.inputValue(), "keep this question");
          await activate(button("重试本条消息"));
          await page.waitForFunction(() => window.reqs.length === 2);
          assert.deepEqual(await page.evaluate(() => window.reqs[1]), first);
          await page.evaluate(() => window.reply(null, "Beta"));
          await page.getByText("备用模型已接替", { exact: true }).waitFor();
          await page
            .getByText(/首字 .*总计/)
            .first()
            .waitFor();
          await button("发送").waitFor();
          assert.equal(await area.inputValue(), "");
          if (!floating) await activate(page.locator("summary").filter({ hasText: "对话选项" }));
          assert.match(await backup.innerText(), /不使用备用模型/);
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
          if (!floating) {
            await activate(page.getByRole("combobox", { name: "更多工具" }));
            await activate(page.getByRole("option", { name: "用量", exact: true }));
            await page.getByRole("heading", { name: "模型响应耗时" }).waitFor();
            const table = page.getByRole("table").filter({ hasText: "首字" });
            assert.match(await table.innerText(), /Beta\s+1\s+0/);
            assert.match(await table.innerText(), /Alpha → Beta\s+0\s+1/);
          }
        },
      );
    }
    await t.test("model names appear once and endpoints stay out of the trigger", async (t) => {
      const { page, picker, activate } = await open(t, "?sameModelName");
      assert.equal((await picker.innerText()).trim(), "默认 · Alpha");
      await activate(picker);
      const beta = page.getByRole("option", { name: /Beta/ });
      await beta.waitFor();
      assert.match(await beta.innerText(), /fixture/);
      await activate(beta);
      // Base UI keeps the closing listbox in the trigger during the exit animation.
      await beta.waitFor({ state: "detached" });
      await page.waitForFunction(
        (trigger) => trigger.innerText.trim() === "Beta",
        await picker.elementHandle(),
      );
      const hint = await picker.getAttribute("aria-describedby");
      assert.equal(await page.locator(`[id="${hint}"]`).innerText(), "fixture");
      assert.equal((await picker.innerText()).trim(), "Beta");
    });
    await t.test("fallback can be cleared and cannot change a reviewed destination", async (t) => {
      const { page, activate, area, click } = await open(t);
      const picker = page.getByRole("combobox", { name: "备用模型", exact: true });
      const choose = async (name) => {
        await activate(picker);
        await activate(page.getByRole("option", { name }));
      };
      await area.fill("reviewed message");
      await activate(page.locator("summary").filter({ hasText: "对话选项" }));
      await choose(/Beta/);
      await choose("不使用备用模型");
      await page.getByText(/两次调用都可能计费/).waitFor({ state: "detached" });
      await choose(/Beta/);
      await click("预览发送内容");
      await click("按预览发送");
      await page.waitForFunction(() => window.reqs.length === 1);
      const sent = await page.evaluate(() => window.reqs[0]);
      assert.equal(sent.contextDigest, "c".repeat(64));
      assert.equal(sent.fallback, undefined);
      await page.evaluate(() => window.reply("BOT_MODEL_TIMEOUT"));
      await click("重试本条消息");
      await page.waitForFunction(() => window.reqs.length === 2);
      assert.deepEqual(await page.evaluate(() => window.reqs[1]), sent);
      await page.evaluate(() => window.reply());
    });
    await t.test("a failed or unconfirmed stop can be retried for the same request", async (t) => {
      const { page, click, area } = await open(t);
      await area.fill("pending request");
      await area.press("Enter");
      for (const count of [1, 2, 3]) {
        await click("停止回答");
        await page.waitForFunction((n) => window.stopAttempts === n, count);
      }
      await page.evaluate(() => window.reply());
      await page.getByRole("button", { name: "发送", exact: true }).waitFor();
    });
    await t.test(
      "workbench filters by Bot, searches jobs and opens the scoped destination",
      async (t) => {
        const { page, click, activate } = await open(t, "?workbench");
        await click("后台任务");
        const title = (text) => page.getByText(text, { exact: true });
        await title("Review changes").waitFor();
        await activate(page.getByRole("combobox", { name: "选择 Bot" }));
        await activate(page.getByRole("option", { name: "Local Bot", exact: true }));
        await title("Review changes").waitFor({ state: "detached" });
        await title("Validate docs").waitFor();
        const search = page.getByRole("searchbox");
        await search.fill("  INDEX ");
        await title("Validate docs").waitFor({ state: "detached" });
        await activate(page.getByRole("button").filter({ hasText: "Build index" }));
        const { tab, botId, projectId, goalId } = await page.evaluate(() => window.reqs[0]);
        assert.deepEqual(
          { tab, botId, projectId, goalId },
          { tab: "jobs", botId: "bot1", projectId: "doc", goalId: "j1" },
        );
        await click("今天");
        await click("后台任务");
        assert.equal(await search.inputValue(), "");
        await title("Validate docs").waitFor();
        assert.equal(await title("Review changes").count(), 0);
      },
    );

    await t.test(
      "model profiles keep literal input, require confirmation and keep shared keys",
      async (t) => {
        const { page, click, button, activate } = await open(t, "?settings&profiles");
        const literalInputs = async (fields, count) => {
          assert.equal(await fields.count(), count);
          for (const field of await fields.all()) {
            assert.equal(await field.getAttribute("autocorrect"), "off");
            assert.equal(await field.getAttribute("autocapitalize"), "none");
            assert.equal(await field.getAttribute("spellcheck"), "false");
          }
        };
        await activate(button("核对模型").first());
        await page.getByText(/服务返回的列表中没有此模型/).waitFor();
        await activate(button("添加模型").first());
        await page.getByLabel("输入或搜索模型 ID").waitFor();
        await literalInputs(page.locator("form input"), 2);
        await activate(button("添加模型").first());
        await activate(page.locator("summary").filter({ hasText: "添加自定义" }));
        await literalInputs(page.locator('details input[type="text"]'), 3);
        const name = page.getByLabel(/配置名称/);
        await name.fill("deepseek-v4-flash");
        await click("移除配置 Beta");
        await page.getByText(/移除“Beta”.*model-1.*密钥和其他配置都会保留/).waitFor();
        await click("取消");
        assert.equal(await button("确认移除").count(), 0);
        assert.equal(await page.getByText("2 个配置共用密钥").count(), 2);
        await click("移除配置 Alpha");
        await click("确认移除");
        await page.getByText(/有 Bot 正在使用/).waitFor();
        await click("移除配置 Beta");
        await click("确认移除");
        await button("移除配置 Beta").waitFor({ state: "detached" });
        await page.getByText(/已移除配置“Beta”/).waitFor();
        assert.equal(await page.getByText("2 个配置共用密钥").count(), 0);
        assert.equal(await page.getByText("密钥已就绪").count(), 1);
        assert.equal(await name.inputValue(), "deepseek-v4-flash");
      },
    );
    await t.test(
      "settings protect drafts, target the selected key and verify online backups",
      async (t) => {
        const { page, click, activate } = await open(t, "?settings");
        const custom = page.locator("summary").filter({ hasText: "添加自定义" });
        await activate(custom);
        const profile = page.getByLabel(/配置名称/);
        await profile.fill("fixture drafts");
        await click("设置密钥");
        await click("继续编辑");
        assert.equal(await profile.inputValue(), "fixture drafts");
        await click("设置密钥");
        await click("放弃更改");
        const key = page.getByPlaceholder("provider.openai.api_key");
        await key.waitFor();
        assert.equal(await key.inputValue(), "fixture.key");
        await click("MCP");
        await page.getByPlaceholder("http://127.0.0.1:8000/mcp").fill("http://localhost:8001/mcp");
        await click("备份");
        await click("放弃更改");
        await click("创建 SQLite 在线备份");
        await page.getByText(/已备份并验证 7 页.*fixture.db/).waitFor();
        await click("模型");
        await activate(custom);
        assert.equal(await profile.inputValue(), "");
      },
    );
    await t.test(
      "history can start a task only after a writable target and confirmation",
      async (t) => {
        const { page, click, button, activate } = await open(t);
        const pickDoc = async () => {
          await activate(page.getByRole("combobox", { name: "选择一个可写的目标文件夹" }));
          await activate(page.getByRole("option", { name: /Docs/ }));
        };
        await click("转为任务");
        assert.equal(await button("确认执行").isDisabled(), true);
        await pickDoc();
        await click("取消");
        assert.equal(await page.evaluate(() => window.reqs.length), 0);
        await click("转为任务");
        assert.equal(await button("确认执行").isDisabled(), true);
        await pickDoc();
        await click("确认执行");
        await page.getByTitle("run-accepted").waitFor();
        assert.deepEqual(await page.evaluate(() => window.reqs), [
          {
            workspaceId: "ws1",
            botId: "bot1",
            turnId: "turn0",
            prompt: "fixture Q",
            projectId: "doc",
            modelProfile: "Alpha",
            environment: "local",
            confirm: true,
          },
        ]);
      },
    );
    await t.test(
      "cockpit steering, approval, checks and merge retain their reviewed targets",
      async (t) => {
        const { page, click, area } = await open(t, "?cockpit");
        await area.fill("continue");
        await click("Steer");
        await page.waitForFunction(() => document.querySelector("textarea").value === "");
        await click("Approve");
        await click("Check");
        await click("Merge");
        assert.deepEqual(await page.evaluate(() => window.reqs), [
          {
            workspaceId: "ws1",
            expectedVersion: 7,
            body: { type: "run.steer", runId: "run1", message: "continue", mode: "queue" },
          },
          {
            workspaceId: "ws1",
            expectedVersion: 3,
            body: {
              type: "approval.respond",
              approvalId: "approval",
              decision: "allow",
              digest: "approval-digest",
              scopeGrant: "once",
            },
          },
          {
            workspaceId: "ws1",
            body: { type: "check.run", runId: "run1", digest: "review-digest" },
          },
          {
            workspaceId: "ws1",
            body: {
              type: "merge.execute",
              runId: "run1",
              strategy: "squash",
              digest: "review-digest",
              expectedHeadSha: "head",
            },
          },
        ]);
      },
    );
    await t.test(
      "reviewed retries survive timeout and reload, conflicts require a fresh preview",
      async (t) => {
        const { page, area, button, click } = await open(t);
        await area.fill("question");
        await click("预览发送内容");
        await click("按预览发送");
        await page.waitForFunction(() => window.reqs.length === 1);
        const id = await page.evaluate(() => window.reqs[0].requestId);
        await page.evaluate(() => window.reply("BOT_MODEL_TIMEOUT"));
        await page.getByText("确认重新发送", { exact: true }).waitFor();
        await page.reload();
        await page.waitForFunction(() => document.querySelector("textarea")?.value === "question");
        await area.press("Enter");
        await page.waitForFunction(() => window.reqs.length === 1);
        assert.deepEqual(
          await page.evaluate(() => [window.reqs[0].requestId, window.reqs[0].contextDigest]),
          [id, "c".repeat(64)],
        );
        await page.evaluate(() => window.reply("BOT_REQUEST_CONFLICT"));
        const stale = page.getByText(/预览内容已变化/).first();
        await stale.waitFor();
        await area.fill("changed");
        await area.press("Enter");
        await button("重试").waitFor();
        await stale.waitFor();
        assert.equal(await page.evaluate(() => window.reqs.length), 1);
        await click("预览发送内容");
        await click("按预览发送");
        await page.waitForFunction(() => window.reqs.length === 2);
        assert.notEqual(await page.evaluate(() => window.reqs[1].requestId), id);
        await page.evaluate(() => window.reply());
        await button("发送").waitFor();
      },
    );
    await t.test(
      "plan draft replacement requires consent and cannot overwrite pending messages",
      async (t) => {
        const { page, area, click, button, allFolders, activate } = await open(t);
        await area.fill("original");
        await allFolders();
        const search = page.getByRole("textbox", { name: /精确文本/ });
        await search.fill("fixture");
        await page
          .locator("input[type=file]")
          .first()
          .setInputFiles({
            name: "note.txt",
            mimeType: "text/plain",
            buffer: Buffer.from("fixture"),
          });
        const note = page.getByText(/note[.]txt/).first();
        await note.waitFor();
        await click("起草任务");
        const dialog = page.getByRole("dialog");
        const choose = async (name) => {
          // Let the dialog take initial focus before sending keyboard input in WebKit.
          await page.waitForFunction(() => !!document.activeElement?.closest('[role="dialog"]'));
          await activate(dialog.getByRole("button", { name, exact: true }));
        };
        await choose("取消");
        await dialog.waitFor({ state: "hidden" });
        assert.equal(await area.inputValue(), "original");
        assert.equal(await search.inputValue(), "fixture");
        await note.waitFor();
        await click("起草任务");
        await choose("替换草稿");
        await dialog.waitFor({ state: "hidden" });
        assert.match(await area.inputValue(), /r1/);
        assert.equal(await search.inputValue(), "");
        await note.waitFor({ state: "hidden" });
        await area.press("Enter");
        await page.waitForFunction(() => window.reqs.length === 1);
        assert.equal(
          await page.evaluate(() => {
            const [input] = window.reqs;
            return (
              !input.attachments &&
              !input.search &&
              !input.smartSearch &&
              input.projectIds.join() === "doc"
            );
          }),
          true,
        );
        assert.equal(await button("起草任务").isDisabled(), true);
        await page.evaluate(() => window.reply("BOT_MODEL_TIMEOUT"));
        await button("发送").waitFor();
        assert.match(await area.inputValue(), /r1/);
      },
    );
    await t.test("a floating reply leaves a main-window draft on its reviewed model", async (t) => {
      const { page, ctx, picker, area, activate } = await open(t);
      const floating = await ctx.newPage();
      await floating.goto(url + "?float");
      const input = floating.locator("textarea");
      async function send(n) {
        await input.fill("fixture");
        await input.press("Enter");
        await floating.waitForFunction((count) => window.reqs.length === count, n);
        await floating.evaluate(() => window.reply());
        await floating.waitForFunction(() => document.querySelector("textarea").value === "");
      }
      await send(1);
      await page.reload();
      await activate(picker);
      await activate(page.getByRole("option", { name: /Beta/ }));
      await area.fill("unsent");
      await page.waitForFunction(() =>
        Object.entries(localStorage).some(
          ([key, v]) => key.endsWith("thread.draft") && v === "unsent",
        ),
      );
      await send(2);
      await page.reload();
      await page.waitForFunction(() => document.querySelector("textarea")?.value === "unsent");
      assert.match(await picker.innerText(), /Beta/);
    });
    await t.test(
      "empty scope survives lost preferences and config changes preserve a new draft",
      async (t) => {
        const { page, area, picker, click, button, allFolders, activate } = await open(t);
        await page.evaluate(() => localStorage.clear());
        await page.reload();
        await area.fill("scope");
        await area.press("Enter");
        await page.waitForFunction(() => window.reqs.length === 1);
        assert.deepEqual(await page.evaluate(() => window.reqs[0].projectIds), []);
        await page.evaluate(() => window.reply());
        await button("发送").waitFor();
        await allFolders();
        await area.fill("keep model and scope");
        await activate(page.getByRole("combobox", { name: "更多工具" }));
        await activate(page.getByRole("option", { name: "编辑 Bot" }));
        await click("保存更改");
        await button("发送").waitFor();
        assert.match(await picker.innerText(), /Alpha/);
        await area.press("Enter");
        await page.waitForFunction(() => window.reqs.length === 2);
        assert.deepEqual(
          await page.evaluate(() => [window.reqs[1].modelProfile, window.reqs[1].projectIds]),
          ["Alpha", ["doc"]],
        );
      },
    );
  });
}
