import { expect, test, type Page } from "@playwright/test";
import { withinAuthLimit } from "./auth-window.js";
import { setPreference } from "./desktop-preferences.js";

test.use({ locale: "en-US" });

function modelPicker(page: Page) {
  return page.getByRole("button", { name: /^(Choose model,|选择模型，)/ });
}

async function switchModel(page: Page, model: string) {
  await modelPicker(page).click();
  const panel = page.getByRole("dialog", { name: /Choose model|选择模型/ });
  await panel.getByRole("textbox").fill(model);
  await panel.getByRole("textbox").press("Enter");
  await expect(panel).toBeHidden();
  await expect(modelPicker(page)).toContainText(model);
}

test("preview allows drafting without claiming to have a native agent", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: /File permissions/ })).toHaveCount(0);
  await expect(modelPicker(page)).toHaveCount(0);
  await page.keyboard.press("Control+Backquote");
  await expect(page.getByRole("button", { name: "Terminal", exact: true })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Terminal" })).toHaveCount(0);
  await page.getByRole("button", { name: "Explain code" }).click();
  const composer = page.getByRole("textbox", { name: "Message" });
  await expect(composer).toHaveValue(/Explain how/);
  await expect(page.getByRole("button", { name: "Copy prompt" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Send message" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Sign in" })).toHaveCount(0);
  await page.getByRole("radio", { name: "Dark" }).check();
  await page.getByRole("button", { name: "New chat", exact: true }).click();
  await expect(composer).toHaveValue("");
  await page.reload();
  await expect(page.getByRole("radio", { name: "Dark" })).toBeChecked();
});

test("switching language keeps a draft and saves the preference locally", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/");
  const composer = page.getByRole("textbox");
  await composer.fill("Keep this draft");
  const language = page.getByRole("group", { name: "Language" });
  await language.getByRole("radio", { name: "English" }).press("ArrowRight");
  await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
  await expect(page.getByRole("heading", { name: "想了解哪段代码？" })).toBeVisible();
  await expect(page.getByRole("radio", { name: "跟随系统" })).toBeChecked();
  await expect(page.getByText(/打开 Kipivo 桌面应用即可发送/)).toBeVisible();
  await expect(composer).toHaveValue("Keep this draft");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.reload();
  await expect(
    page.getByRole("group", { name: "语言" }).getByRole("radio", { name: "简体中文" }),
  ).toBeChecked();
  expect(
    (await page.context().cookies()).find((cookie) => cookie.name === "kipivo.locale"),
  ).toBeUndefined();
  await page.getByRole("button", { name: "解释代码" }).click();
  await expect(composer).toHaveValue(/请解释这段代码/);
  await expect(page.getByRole("button", { name: "复制提问" })).toBeEnabled();
});

test.describe("desktop locale detection", () => {
  test.use({ locale: "zh-CN" });
  test("uses the system language when the saved language is invalid", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("kipivo.locale", "en-US%"));
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
    await expect(page.getByRole("button", { name: "审查改动" })).toBeVisible();
  });

  test("a saved regional language takes precedence over the system language", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("kipivo.locale", "en-GB"));
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page.getByRole("radio", { name: "English" })).toBeChecked();
  });

  test("switching language still works when preference storage is unavailable", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const { getItem, setItem } = Storage.prototype;
      Storage.prototype.getItem = function (key) {
        if (key === "kipivo.locale") throw new DOMException("Storage blocked", "SecurityError");
        return getItem.call(this, key);
      };
      Storage.prototype.setItem = function (key, value) {
        if (key === "kipivo.locale") throw new DOMException("Storage blocked", "SecurityError");
        setItem.call(this, key, value);
      };
    });
    await page.goto("/");
    await expect(page.getByRole("radio", { name: "简体中文" })).toBeChecked();
    await page.getByRole("radio", { name: "English" }).check();
    await expect(page.getByRole("heading", { name: "Ask about your code" })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("radio", { name: "简体中文" })).toBeChecked();
  });
});

type TerminalProbe = { opened: number; closed: number[]; resized: number[]; input: number[] };

// Use the real terminal emulator and a deterministic, byte-oriented host.
async function terminalHost(page: Page) {
  await page.addInitScript(() => {
    const state: TerminalProbe = { opened: 0, closed: [], resized: [], input: [] };
    const readers = new Map<number, (data: number[]) => void>();
    const output = new Map<number, number[][]>();
    Object.assign(window, {
      isTauri: true,
      terminalTest: state,
      __TAURI_INTERNALS__: {
        async invoke(
          command: string,
          args: { id: number; size: { cols: number; rows: number }; data: number[] },
        ) {
          if (command === "new_chat") return null;
          if (command === "open_terminal" || command === "resize_terminal") {
            if (
              Object.keys(args.size).sort().join() !== "cols,rows" ||
              !args.size.cols ||
              !args.size.rows
            )
              throw "TERMINAL_INVALID_INPUT";
          }
          if (command === "open_terminal") {
            if (Object.keys(args).length !== 1) throw "TERMINAL_INVALID_INPUT";
            const id = ++state.opened;
            const bytes = new TextEncoder().encode("shell-" + id + " 你好\r\n");
            output.set(id, [Array.from(bytes.slice(0, 9)), Array.from(bytes.slice(9))]);
            return id;
          }
          const { id } = args;
          if (command === "read_terminal") {
            return (
              output.get(id)?.shift() ??
              new Promise<number[]>((resolve) => readers.set(id, resolve))
            );
          }
          if (command === "write_terminal") {
            state.input.push(...args.data);
            if (args.data[0] === 4) readers.get(id)?.([]);
            return null;
          }
          if (command === "resize_terminal") {
            state.resized.push(args.size.rows);
            return null;
          }
          if (command === "close_terminal") {
            readers.get(id)?.([]);
            state.closed.push(id);
            return true;
          }
          throw new Error("Unexpected command");
        },
      },
    });
  });
  await page.goto("/");
  return () =>
    page.evaluate(
      () => (window as Window & typeof globalThis & { terminalTest: TerminalProbe }).terminalTest,
    );
}

test("the terminal keeps local shells and the chat draft separate across visibility and preference changes", async ({
  page,
}) => {
  const state = await terminalHost(page);
  const composer = page.getByRole("textbox", { name: "Message" });
  await composer.fill("keep this draft");
  expect((await state()).opened).toBe(0);
  await page.keyboard.press("Control+Backquote");
  const panel = page.getByRole("region", { name: "Terminal" });
  const input = panel.getByRole("textbox", { name: "Terminal input" });
  const rows = panel.locator(".xterm-rows:visible");
  await expect(input).toBeFocused();
  await expect(rows).toContainText("shell-1 你好");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Control+c");
  await expect.poll(async () => (await state()).input).toEqual([27, 91, 65, 3]);
  await page.keyboard.press("Control+Backquote");
  await expect(panel).toBeHidden();
  const toggle = page.getByRole("button", { name: "Terminal", exact: true });
  await expect(toggle).toBeFocused();
  await toggle.click();
  await expect(input).toBeFocused();
  await expect(rows).toContainText("shell-1");
  await panel.getByTitle("New terminal").click();
  await expect(rows).toContainText("shell-2");
  await panel.getByRole("button", { name: "Terminal 1" }).click();
  await expect(rows).toContainText("shell-1");
  const before = (await state()).resized.length;
  await panel.getByTitle("Maximize terminal").click();
  await expect.poll(async () => (await state()).resized.length).toBeGreaterThan(before);
  await expect(composer).toBeHidden();
  await page.keyboard.press("Control+Backquote");
  await expect(panel).toBeHidden();
  await expect(composer).toBeInViewport({ ratio: 1 });
  await expect(composer).toHaveValue("keep this draft");
  await page.keyboard.press("Control+Backquote");
  await expect(composer).toBeHidden();
  await panel.getByTitle("Restore terminal").click();
  await setPreference(page, "Dark");
  await setPreference(page, "English", true);
  await expect(page.getByRole("textbox", { name: "终端输入" })).toHaveCount(1);
  await expect(page.getByRole("textbox", { name: "发送消息" })).toHaveValue("keep this draft");
  expect(await state()).toMatchObject({ opened: 2, closed: [], input: [27, 91, 65, 3] });
  await page.getByTitle("关闭终端并结束 Shell").click();
  await expect.poll(async () => (await state()).closed).toEqual([1]);
  await expect(page.locator(".xterm-rows:visible")).toContainText("shell-2");
  await page.getByTitle("关闭终端并结束 Shell").click();
  await expect.poll(async () => (await state()).closed).toEqual([1, 2]);
  await expect(page.getByRole("button", { name: "终端", exact: true })).toBeFocused();
});

test("the desktop toolbar stays on one row as the window grows from its minimum size", async ({
  page,
}) => {
  await terminalHost(page);
  const newChat = page.getByRole("button", { name: "New chat", exact: true });
  const toggle = page.getByRole("button", { name: "Terminal", exact: true });
  await expect(modelPicker(page)).toBeEnabled();
  // A 480px tall macOS window leaves 448px for the WebView below the title bar.
  for (const width of [480, 550, 580, 640]) {
    await page.setViewportSize({ width, height: 448 });
    const newChatBox = await newChat.boundingBox();
    const toggleBox = await toggle.boundingBox();
    expect(toggleBox!.y).toBeLessThan(newChatBox!.y + newChatBox!.height);
    await expect(page.getByRole("button", { name: "Explain code" })).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("contentinfo")).toBeInViewport({ ratio: 1 });
  }
});

test("a shell can exit and restart and the terminal controls fit a small window", async ({
  page,
}) => {
  await page.setViewportSize({ width: 480, height: 480 });
  const state = await terminalHost(page);
  await page.getByRole("button", { name: "Terminal", exact: true }).click();
  const rows = page.locator(".xterm-rows:visible");
  await expect(rows).toContainText("shell-1");
  await page.keyboard.press("Control+d");
  await expect(page.getByText("Shell exited.")).toBeVisible();
  await page.getByRole("button", { name: "Restart shell" }).click();
  await expect(rows).toContainText("shell-2");
  expect((await state()).closed).toEqual([1]);
  for (let n = 3; n <= 5; n++) {
    await page.getByTitle("New terminal").click();
    await expect(rows).toContainText("shell-" + n);
  }
  await expect(page.getByTitle("New terminal")).toBeDisabled();
  await page.setViewportSize({ width: 320, height: 480 });
  await expect(page.getByTitle("Hide terminal")).toBeInViewport();
  await expect(page.getByRole("button", { name: "Terminal 4" })).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("textbox", { name: "Message" })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.getByTitle("Hide terminal").click();
  expect(await state()).toMatchObject({ opened: 5, closed: [1] });
});

// Exercise the webview boundary without using credentials or starting a model in CI.
// The opt-in Rust live test covers the actual CLI and its session IDs.
test("local chat sends, renders inert markdown and stops while the account is unavailable", async ({
  page,
}) => {
  await page.route("**/api/auth/get-session", (route) => route.abort());
  await page.addInitScript(() => {
    // A slow credential store must not block startup, the picker or the first turn.
    const status = Promise.withResolvers<string>();
    let folder: string | null = null;
    let cancel: (() => void) | undefined;
    Object.assign(window, {
      isTauri: true,
      __KIPIVO_WEB_ORIGIN__: "https://app.example.test",
      __TAURI_INTERNALS__: {
        transformCallback: () => 1,
        async invoke(
          command: string,
          args: {
            clearFolder: boolean;
            launch: { prompt: string; resume: string | null };
            events: { onmessage: (event: object) => void };
          },
        ) {
          if (command === "load_token") return status.promise;
          if (command === "choose_folder") return (folder = "example");
          if (command === "request_chat_access") return true;
          if (command === "new_chat") return args.clearFolder ? (folder = null) : folder;
          if (command === "stop_reply") {
            if (!cancel) return false;
            cancel();
            return true;
          }
          if (command !== "start_agent") throw new Error("Unexpected native command");
          status.resolve("example");
          const output = (record: object) =>
            args.events.onmessage({ type: "stdout", line: JSON.stringify(record) });
          output({ type: "thread.started", thread_id: "aa-11" });
          output({ type: "item.started", item: { type: "command_execution", command: "private" } });
          if (args.launch.prompt === "follow up") {
            if (args.launch.resume !== "aa-11") throw "PROCESS_FAILED";
            await new Promise<void>((_, reject) => {
              cancel = () => reject("STOPPED");
            });
          } else {
            // Larger Tauri channel payloads may arrive after invoke() resolves.
            setTimeout(() => {
              output({
                type: "item.completed",
                item: {
                  type: "agent_message",
                  text: [
                    "The sum is **11**. [Read more](https://example.test/) ![image](https://example.test/file)",
                    "- Add the values\n- Check the result",
                    "| Result |\n| --- |\n| 11 |",
                    "```ts\n// " + "x".repeat(200) + "\n```",
                  ].join("\n\n"),
                },
              });
              output({ type: "turn.completed" });
            }, 30);
            return 4;
          }
        },
      },
    });
  });
  await page.goto("/");
  await expect(modelPicker(page)).toHaveText("Default model");
  await expect(page.locator("body")).not.toContainText(/\b(Codex|Pi|ACP)\b/i);
  await expect(page.getByRole("combobox")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "Choose folder" }).click();
  const text = page.getByRole("textbox");
  await text.fill("Read sum.ts");
  await text.press("Shift+Enter");
  await expect(text).toHaveValue("Read sum.ts\n");
  await text.press("Enter");
  const stream = page.getByRole("log");
  await expect(stream.locator("strong")).toHaveText("11");
  await expect(stream).toContainText("Read more (https://example.test/)");
  await expect(page.getByRole("button", { name: "Kipivo account" })).toBeEnabled();
  await expect(stream.locator("img, a")).toHaveCount(0);
  await expect(stream.getByRole("button", { name: "Copy code" })).toBeVisible();
  await expect(stream.getByRole("listitem")).toHaveCount(2);
  await expect(stream.getByRole("cell")).toHaveText("11");
  await page.setViewportSize({ width: 480, height: 480 });
  const code = stream.locator("pre");
  expect(await code.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  expect(await stream.evaluate((el) => el.scrollWidth)).toBeLessThanOrEqual(480);
  await text.fill("follow up");
  const permissions = page.getByRole("button", { name: /File permissions/ });
  await permissions.click();
  await page.getByRole("menuitemradio", { name: /^Full access/ }).click();
  await expect(permissions).toHaveText("Full access");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(permissions).toBeDisabled();
  await expect(page.getByRole("button", { name: "example" })).toBeDisabled();
  await page.getByRole("button", { name: "Stop reply" }).click();
  await expect(page.getByRole("alert")).toContainText("Stopped.");
  await expect(permissions).toHaveText("Full access");
  await setPreference(page, "简体中文");
  await expect(page.getByRole("alert")).toContainText("已停止。");
  await expect(stream).toContainText("The sum is");
  await expect(page.getByRole("button", { name: "复制回复" })).toBeVisible();
  await page.getByRole("button", { name: "编辑提问" }).click();
  await setPreference(page, "English");
  await expect(text).toHaveValue("follow up");
  await page.getByRole("button", { name: "New chat", exact: true }).click();
  await expect(stream).toHaveCount(0);
  await expect(permissions).toHaveText("Read-only");
  await expect(page.getByRole("button", { name: "example" })).toBeVisible();
  await page.getByRole("button", { name: /Remove folder/ }).click();
  await expect(page.getByRole("button", { name: "Choose folder" })).toBeVisible();
});

for (const [first, second, cancel] of [
  ["access-menu", "model-picker", "Escape"],
  ["model-picker", "access-menu", "Tab"],
] as const) {
  test(`the composer loads ${first} independently and can cancel ${second} while loading`, async ({
    page,
  }) => {
    const requested: string[] = [];
    const release = Promise.withResolvers<void>();
    // Match both Vite's development modules and its hashed production chunks.
    const popup = /\/(model-picker|access-menu)(?:\.tsx|-[\w-]+\.js)(?:\?.*)?$/;
    await page.route(popup, async (route) => {
      const url = route.request().url();
      const name = url.includes("/" + first) ? first : second;
      requested.push(name);
      if (name === second) await release.promise;
      await route.continue();
    });
    await terminalHost(page);
    const menu = page.getByRole("menu");
    const panel = page.getByRole("dialog", { name: "Choose model" });
    const controls = {
      "model-picker": {
        trigger: modelPicker(page),
        key: "Enter",
        focus: panel.getByRole("textbox"),
        popup: panel,
      },
      "access-menu": {
        trigger: page.getByRole("button", { name: /File permissions/ }).first(),
        key: "ArrowDown",
        focus: menu.getByRole("menuitemradio").first(),
        popup: menu,
      },
    };
    const ready = controls[first];
    const delayed = controls[second];
    await expect(ready.trigger).toBeEnabled();
    await expect(delayed.trigger).toBeEnabled();
    expect(requested).toEqual([]);

    await ready.trigger.press(ready.key);
    await expect(ready.focus).toBeFocused();
    expect(requested).toEqual([first]);
    await page.keyboard.press("Escape");
    await expect(ready.trigger).toBeFocused();

    await delayed.trigger.press(delayed.key);
    await expect.poll(() => requested).toEqual([first, second]);
    await expect(delayed.trigger).toHaveAttribute("aria-busy", "true");
    await page.keyboard.press(cancel);
    await expect(delayed.trigger).toHaveAttribute("aria-busy", "false");
    const loaded = page.waitForResponse(popup);
    release.resolve();
    await loaded;
    await ready.trigger.click();
    await expect(ready.popup).toBeVisible();
    await expect(delayed.popup).toBeHidden();
    await page.keyboard.press("Escape");
    await delayed.trigger.press(delayed.key);
    await expect(delayed.focus).toBeFocused();
    expect(requested).toEqual([first, second]);
  });
}

test("the model picker searches, saves favorites, and applies settings without losing the thread", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const models = ["Astra", "Sol", "Terra", "Luna", "Nova", "Vega", "Other"].map(
      (title, priority) => ({
        slug: "gpt-" + title.toLowerCase(),
        display_name: "GPT-6-" + title,
        priority,
        visibility: "list",
        default_reasoning_level: "medium",
        supported_reasoning_levels: (priority === 0
          ? ["low", "medium", "high", "persistent"]
          : ["medium"]
        ).map((effort) => ({ effort })),
        additional_speed_tiers: priority === 0 ? ["fast"] : [],
      }),
    );
    let folder: string | null = null;
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        transformCallback: () => 1,
        async invoke(
          command: string,
          args: {
            source: string;
            launch: {
              resume: string | null;
              access: string;
              model: { id: string; effort: string; fast: boolean };
            };
            events: { onmessage: (event: object) => void };
          },
        ) {
          if (command === "new_chat") return folder;
          if (command === "model_catalog")
            return args.source === "pi"
              ? { table: "sample local-model 128K 16K yes no" }
              : { models };
          if (command === "choose_folder") return (folder = "example");
          if (command === "request_chat_access") return true;
          if (command !== "start_agent") throw "CHAT_UNAVAILABLE";
          const { model, access, resume } = args.launch;
          const text = [
            model.id,
            model.effort,
            model.fast ? "fast" : "standard",
            access,
            resume ?? "fresh",
          ].join(" / ");
          for (const record of [
            { type: "thread.started", thread_id: "ab-12" },
            { type: "item.completed", item: { type: "agent_message", text } },
            { type: "turn.completed" },
          ])
            args.events.onmessage({ type: "stdout", line: JSON.stringify(record) });
          return 3;
        },
      },
    });
  });
  await page.goto("/");
  const picker = modelPicker(page);
  const panel = page.getByRole("dialog", { name: "Choose model" });
  const search = panel.getByRole("textbox");
  const composer = page.getByRole("textbox", { name: "Message", exact: true });
  await expect(picker).toHaveAccessibleName("Choose model, 6 Astra Medium");
  await page.getByRole("button", { name: "Choose folder" }).click();
  await composer.fill("example");
  await picker.press("Enter");
  await expect(search).toBeFocused();
  await picker.click();
  await expect(panel).toBeHidden();
  await picker.click();
  await expect(search).toBeFocused();
  await expect(panel).not.toContainText(/\b(Codex|Pi|ACP)\b/);
  await expect(panel.locator("[data-model]")).toHaveCount(6);
  await expect(panel.getByRole("button", { name: "GPT-6-Vega", exact: true })).toBeInViewport();
  await panel.getByRole("button", { name: "Show more" }).click();
  await expect(panel.getByRole("button", { name: "GPT-6-Other", exact: true })).toBeVisible();
  await search.fill("astr");
  await panel.getByRole("button", { name: "Favorite GPT-6-Astra" }).click();
  await panel.getByRole("button", { name: "Favorites", exact: true }).click();
  await expect(panel.getByRole("button", { name: "GPT-6-Astra", exact: true })).toBeVisible();
  await expect(panel.getByRole("button", { name: "GPT-6-Sol", exact: true })).toHaveCount(0);
  await panel.getByRole("button", { name: "Persistent" }).click();
  await panel.getByRole("button", { name: "Fast", exact: true }).click();
  const access = panel.getByRole("button", { name: /File permissions/ });
  await access.press("Enter");
  await expect(page.getByRole("menu")).toBeVisible();
  // Assistive activation can deliver Escape to the previous input instead of the menu.
  await search.dispatchEvent("keydown", { key: "Escape", code: "Escape" });
  await expect(page.getByRole("menu")).toBeHidden();
  await expect(panel).toBeVisible();
  await access.click();
  await page.getByRole("menuitemradio", { name: /^Full access/ }).click();
  await expect(picker).toHaveAccessibleName("Choose model, 6 Astra Persistent Fast");
  await composer.click();
  await expect(panel).toBeHidden();
  await expect(composer).toHaveValue("example");
  await composer.press("Enter");
  const log = page.getByRole("log");
  await expect(log).toContainText("gpt-astra / persistent / fast / fullAccess / fresh");
  await picker.click();
  await search.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(picker).toHaveAccessibleName("Choose model, 6 Sol Medium");
  await composer.fill("next");
  await composer.press("Enter");
  await expect(log).toContainText("gpt-sol / medium / standard / fullAccess / ab-12");
  await picker.click();
  await expect(panel.getByRole("button", { name: "Fast", exact: true })).toHaveCount(0);
  await search.fill("local-model");
  await search.press("Enter");
  await expect(panel).toBeHidden();
  await expect(picker).toContainText("local-model");
  await expect(log).toContainText("gpt-sol");
  await picker.click();
  await search.fill("o");
  await panel.getByRole("button", { name: "GPT-6-Sol", exact: true }).click();
  await expect(panel).toBeHidden();
  await expect(log).toContainText("gpt-sol");
  await picker.click();
  await panel.getByRole("button", { name: "OpenAI" }).click();
  await search.press("Control+1");
  await expect(picker).toHaveAccessibleName("Choose model, 6 Astra Medium");
  await page.reload();
  await picker.click();
  await panel.getByRole("button", { name: "Favorites", exact: true }).click();
  await panel.getByRole("button", { name: "Remove GPT-6-Astra from favorites" }).click();
  await expect(panel).toContainText("Use the star");
  await expect(search).toBeFocused();
  await search.press("Escape");
  await expect(picker).toBeFocused();
});

test("the picker refreshes Pi providers and disambiguates identical models without resetting the chat", async ({
  page,
}) => {
  await page.setViewportSize({ width: 480, height: 480 });
  await page.addInitScript(() => {
    let scans = 0;
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        transformCallback: () => 1,
        async invoke(
          command: string,
          args: {
            source: string;
            events: { onmessage(event: object): void };
            launch: { kind: string };
          },
        ) {
          if (command === "model_catalog" && args.source === "pi") {
            if (++scans === 1) throw "PROCESS_UNAVAILABLE";
            throw "PROCESS_FAILED";
          }
          if (command === "model_catalog" && args.source === "piList") {
            return {
              table: [
                "google-ai-ultra gemini-4-neon 1M 64K yes yes",
                "google-ai-ultra gemini-4-carbon 1M 64K yes yes",
                "google-vertex gemini-4-neon 1M 64K yes yes",
                "google gemini-4-flash 1M 64K yes yes",
                "google gemini-4-hydro 1M 64K yes yes",
                "google gemini-4-helium 1M 64K yes yes",
                "google gemini-4-oxygen 1M 64K yes yes",
              ].join("\n"),
            };
          }
          if (command === "start_agent" && args.launch.kind === "codex") {
            for (const record of [
              { type: "thread.started", thread_id: "ab-12" },
              { type: "item.completed", item: { type: "agent_message", text: "Earlier reply" } },
              { type: "turn.completed" },
            ])
              args.events.onmessage({ type: "stdout", line: JSON.stringify(record) });
            return 3;
          }
          return null;
        },
      },
    });
  });
  await page.goto("/");
  const picker = modelPicker(page);
  const editor = page.getByRole("textbox", { name: "Message" });
  const log = page.getByRole("log");
  const panel = page.getByRole("dialog", { name: /Choose model|选择模型/ });
  const search = panel.getByRole("textbox");
  await editor.fill("Original question");
  await editor.press("Enter");
  await expect(log).toContainText("Earlier reply");
  await editor.fill("Keep my draft");
  await picker.press("Enter");
  await expect(panel.getByRole("button", { name: "Pi", exact: true })).toBeVisible();
  const manage = panel.getByRole("button", { name: "Manage model sources" });
  await manage.press("Enter");
  await expect(panel.getByRole("button", { name: "Back to models" })).toBeFocused();
  const refresh = panel.getByRole("button", { name: "Refresh models" });
  await refresh.press("Enter");
  const ultra = panel.getByRole("button", { name: /Google AI Ultra/ });
  await expect(ultra).toContainText("Models · 2");
  await refresh.click();
  await expect(ultra).toContainText("Models · 2");
  await ultra.press("Enter");
  await expect(search).toBeFocused();
  await expect(panel.getByRole("button", { name: "Gemini 4 Carbon", exact: true })).toBeVisible();
  await expect(panel.locator("[data-model]")).toHaveCount(2);
  const pi = panel.getByRole("button", { name: "Pi", exact: true });
  await pi.click();
  await expect(panel.locator("[data-model]")).toHaveCount(6);
  await expect(panel.locator('[data-model] svg[viewBox="0 0 4 4"]')).toHaveCount(6);
  await expect(panel.getByRole("button", { name: "Show more" })).toBeVisible();
  await search.fill("pi");
  await expect(panel.locator("[data-model]")).toHaveCount(7);
  await expect(panel.getByRole("button", { name: "Show more" })).toHaveCount(0);
  await expect(
    panel.getByRole("button", { name: "Gemini 4 Neon · Google AI Ultra", exact: true }),
  ).toBeVisible();
  await expect(
    panel.getByRole("button", { name: "Gemini 4 Neon · Google Vertex AI", exact: true }),
  ).toBeVisible();
  await search.fill("pi vertex");
  await search.press("Enter");
  await expect(panel).toBeHidden();
  await expect(picker).toContainText("Gemini 4 Neon · Google Vertex AI");
  await expect(picker.locator('svg[viewBox="0 0 4 4"]')).toBeVisible();
  await expect(editor).toHaveValue("Keep my draft");
  await expect(log).toContainText("Earlier reply");

  await setPreference(page, "简体中文");
  await page.setViewportSize({ width: 320, height: 540 });
  await picker.click();
  await panel.getByRole("button", { name: "管理模型来源" }).click();
  await panel.getByRole("button", { name: "刷新列表" }).click();
  await expect(ultra).toContainText("2 个模型");
  await expect(ultra).toBeInViewport({ ratio: 1 });
  expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(search).toBeFocused();
  await search.fill("google ai ultra neon");
  await search.press("Enter");
  await expect(panel).toBeHidden();
  await expect(picker).toContainText("Gemini 4 Neon · Google AI Ultra");
  await picker.press("Enter");
  const levels = panel.getByRole("region", { name: "推理强度" });
  await expect(levels.getByRole("button")).toHaveText(["默认", "Low", "Medium", "High"]);
  await levels.getByRole("button", { name: "High" }).press("Enter");
  await page.keyboard.press("Escape");
  await expect(picker).toHaveAccessibleName(/Google AI Ultra High$/);
  await expect(page.getByRole("textbox", { name: "发送消息" })).toHaveValue("Keep my draft");
  await expect(log).toContainText("Earlier reply");
  await expect(page.getByRole("button", { name: /文件权限/ })).toHaveText("只读");
});

test("the permission menu never exposes a horizontal scrollbar during opening", async ({
  page,
}) => {
  await terminalHost(page);
  await page.setViewportSize({ width: 480, height: 448 });
  for (const language of ["English", "简体中文"]) {
    await setPreference(page, language);
    const trigger = page.getByRole("button", { name: /File permissions|文件权限/ });
    await expect(trigger).toBeEnabled();
    await page.evaluate(() => {
      const samples: { fits: boolean; overflowX: string; opacity: string; rowOpacity: string }[] =
        [];
      const start = performance.now();
      function measure() {
        // A dismissed menu can stay mounted while its exit animation finishes.
        const menu = document.querySelector<HTMLElement>(
          '[data-slot="dropdown-menu-content"][data-open]',
        );
        const row = menu?.querySelector('[role="menuitemradio"]');
        if (menu && row) {
          const { overflowX, opacity } = getComputedStyle(menu);
          samples.push({
            fits: menu.scrollWidth <= menu.clientWidth,
            overflowX,
            opacity,
            rowOpacity: getComputedStyle(row).opacity,
          });
        }
        if (samples.length < 15 && performance.now() - start < 5000) requestAnimationFrame(measure);
      }
      Object.assign(window, { menuFrames: samples });
      requestAnimationFrame(measure);
    });
    await trigger.click();
    const menu = page.getByRole("menu");
    await expect(menu).toBeVisible();
    const frames = () =>
      page.evaluate(() => (window as Window & { menuFrames?: unknown[] }).menuFrames ?? []);
    await expect.poll(async () => (await frames()).length).toBe(15);
    expect(await frames()).toEqual(
      Array(15).fill({ fits: true, overflowX: "hidden", opacity: "1", rowOpacity: "1" }),
    );
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await modelPicker(page).click();
    await expect(page.getByRole("dialog")).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Escape");
  }
});

test("File permissions require a project and persist across turns until revoked or reset", async ({
  page,
}) => {
  const start = Date.now();
  await page.clock.install({ time: start });
  await page.setViewportSize({ width: 480, height: 480 });
  await page.addInitScript(() => {
    let folder: string | null = null;
    let fullRequests = 0;
    let fullTurns = 0;
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        transformCallback: () => 1,
        async invoke(
          command: string,
          args: {
            access: string;
            locale: string;
            clearFolder: boolean;
            launch: { access: string; resume: string | null };
            events: { onmessage: (event: object) => void };
          },
        ) {
          if (command === "new_chat") return args.clearFolder ? (folder = null) : folder;
          if (command === "choose_folder") return (folder = folder ? "second" : "example");
          if (command === "request_chat_access") {
            if (!folder) throw "ACCESS_REQUIRED";
            if (args.access === "fullAccess")
              return ++fullRequests === 2 && args.locale === "zh-CN";
            if (args.access === "readOnly") return true;
            return args.locale === "en";
          }
          if (command !== "start_agent") throw "CHAT_UNAVAILABLE";
          if (args.launch.access === "fullAccess") {
            if (fullRequests !== 2) throw "ACCESS_REQUIRED";
            if (++fullTurns === 2) throw "PROCESS_START_FAILED";
          }
          const output = (record: object) =>
            args.events.onmessage({ type: "stdout", line: JSON.stringify(record) });
          const text = `${args.launch.access} / ${args.launch.resume ?? "fresh"} / ${fullTurns}`;
          output({ type: "thread.started", thread_id: "ab-12" });
          output({ type: "item.completed", item: { type: "agent_message", text } });
          output({ type: "turn.completed" });
          return 3;
        },
      },
    });
  });
  await page.goto("/");
  const menu = page.getByRole("button", { name: /File permissions|文件权限/ });
  const workspace = page.getByRole("menuitemradio", { name: /^Workspace write/ });
  const full = page.getByRole("menuitemradio", { name: /^(Full access|完全访问)/ });
  const text = page.getByRole("textbox");
  const log = page.getByRole("log");
  await text.fill("inspect");
  await menu.press("Enter");
  await expect(page.getByRole("menuitemradio", { name: /^Read-only/ })).toBeChecked();
  await expect(workspace).toBeDisabled();
  await expect(full).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(menu).toBeFocused();
  await menu.click();
  await page.getByRole("menuitem", { name: /Choose a folder/ }).click();
  await expect(page.getByRole("button", { name: "example" })).toBeVisible();
  await expect(text).toHaveValue("inspect");
  await text.press("Enter");
  await expect(log).toContainText("readOnly / fresh");
  await text.fill("apply");
  await menu.press("ArrowDown");
  // The system dialog can suspend WebView animation frames.
  await page.clock.pauseAt(start + 60_000);
  await workspace.press("Enter");
  await expect(menu).toHaveText("Workspace write");
  await expect(page.getByRole("menu", { name: "File permissions" })).toBeHidden();
  await page.clock.resume();
  await menu.click();
  await full.click();
  await expect(menu).toHaveText("Workspace write");
  await expect(page.getByRole("menu", { name: "File permissions" })).toBeHidden();
  await expect(text).toHaveValue("apply");
  await text.press("Enter");
  await expect(log).toContainText("workspaceWrite / ab-12");
  await expect(menu).toHaveText("Workspace write");

  await setPreference(page, "简体中文");
  await menu.click();
  await full.click();
  await expect(menu).toHaveText("完全访问");
  for (const turn of [1, 2, 3, 4]) {
    await text.fill(`follow up ${turn}`);
    await text.press("Enter");
    if (turn === 2) await expect(page.getByRole("alert")).toBeVisible();
    else await expect(log).toContainText(`fullAccess / ab-12 / ${turn}`);
    await expect(menu).toHaveText("完全访问");
  }
  await menu.click();
  await page.getByRole("menuitemradio", { name: /^只读/ }).click();
  await expect(menu).toHaveText("只读");
  await text.fill("continue");
  await text.press("Enter");
  await expect(log).toContainText("readOnly / ab-12");
  await setPreference(page, "English");
  for (const reset of ["folder", "new chat"]) {
    await menu.click();
    await workspace.click();
    await expect(menu).toHaveText("Workspace write");
    await switchModel(page, "Configured model");
    await expect(menu).toHaveText("Workspace write");
    await menu.click();
    await page.getByRole("menuitemradio", { name: /^Read-only/ }).click();
    await expect(menu).toHaveText("Read-only");
    await menu.click();
    await workspace.click();
    await switchModel(page, "Default model");
    await expect(menu).toHaveText("Workspace write");
    if (reset === "folder") await page.getByRole("button", { name: "example" }).click();
    if (reset === "new chat")
      await page.getByRole("button", { name: "New chat", exact: true }).click();
    await expect(menu).toHaveText("Read-only");
  }
});

test("switching sources keeps the draft and shares only missing completed turns on the next send", async ({
  page,
}) => {
  await page.setViewportSize({ width: 480, height: 480 });
  await page.addInitScript(() => {
    type Channel = { id: number; onmessage(frame: object): void };
    let channel = 0;
    let active: Channel | undefined;
    let exit: (reason: string) => void;
    let folder: string | null = null;
    let starts = 0;
    Object.assign(window, {
      isTauri: true,
      starts: () => starts,
      __TAURI_INTERNALS__: {
        transformCallback: () => ++channel,
        async invoke(
          command: string,
          args: {
            channelId: number;
            clearFolder: boolean;
            launch: { kind: string; prompt: string; resume: string | null; access: string };
            events: Channel;
            line: string;
          },
        ) {
          if (command === "choose_folder") return (folder = "sample");
          if (command === "request_chat_access") return !!folder;
          if (command === "new_chat") {
            if (active) throw "CHAT_BUSY";
            return args.clearFolder ? (folder = null) : folder;
          }
          if (command === "start_agent") {
            if (active || !folder) throw "PROCESS_FAILED";
            starts++;
            const { kind, prompt, resume, access } = args.launch;
            if (kind === "codex") {
              const emit = (record: object) =>
                args.events.onmessage({ type: "stdout", line: JSON.stringify(record) });
              const first = prompt === "Violet" && resume === null && access === "fullAccess";
              const resumed =
                prompt.endsWith("Review") &&
                resume === "ab-12" &&
                access === "fullAccess" &&
                /Cobalt.*Saffron/s.test(prompt) &&
                !/Violet|Orchid/.test(prompt);
              if (!first && !resumed) throw "PROCESS_FAILED";
              emit({ type: "thread.started", thread_id: "ab-12" });
              emit({
                type: "item.completed",
                item: { type: "agent_message", text: first ? "Orchid" : "Amber" },
              });
              emit({ type: "turn.completed" });
              return 3;
            }
            if (kind !== "pi" || access !== (starts === 5 ? "readOnly" : "fullAccess"))
              throw "PROCESS_FAILED";
            active = args.events;
            active.onmessage({ type: "ready", cwd: "/sample" });
            return new Promise((_, reject) => {
              exit = reject;
            });
          }
          if (!active || active.id !== args.channelId) throw "CHAT_UNAVAILABLE";
          if (command === "stop_reply") {
            active = undefined;
            exit("STOPPED");
            return true;
          }
          if (command !== "write_agent") throw "CHAT_UNAVAILABLE";
          const { type, id, message } = JSON.parse(args.line);
          const emit = (record: object) =>
            active?.onmessage({ type: "stdout", line: JSON.stringify(record) });
          const first = /Violet.*Orchid.*Cobalt$/s.test(message);
          const returning = /Violet.*Orchid.*Cobalt.*Saffron.*Review.*Amber.*Finish$/s.test(
            message,
          );
          const fresh = message === "Blank";
          if (
            type !== "prompt" ||
            (!first && !returning && !fresh) ||
            /Violet.*Violet|ab-12/s.test(message)
          )
            throw "PROCESS_FAILED";
          emit({ type: "response", command: type, id, success: true });
          const text = fresh ? "Empty" : first ? "Saffron" : "Complete";
          emit({
            type: "message_end",
            message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text }] },
          });
          emit({ type: "agent_settled", aborted: false });
          return null;
        },
      },
    });
  });
  await page.goto("/");
  const starts = () =>
    page.evaluate(() => (window as Window & { starts?: () => number }).starts?.());
  const editor = page.getByRole("textbox", { name: "Message" });
  const log = page.getByRole("log");
  const permissions = page.getByRole("button", { name: /File permissions/ });
  const panel = page.getByRole("dialog", { name: "Choose model" });
  const send = async (prompt: string, answer: string) => {
    await editor.fill(prompt);
    await editor.press("Enter");
    await expect(log).toContainText(answer);
    await expect(modelPicker(page)).toBeEnabled();
  };
  await page.getByRole("button", { name: "Choose folder" }).click();
  await permissions.click();
  await page.getByRole("menuitemradio", { name: /^Full access/ }).click();
  await send("Violet", "Orchid");
  await editor.fill("Cobalt");
  await modelPicker(page).click();
  await panel.getByRole("textbox").fill("Configured model");
  await panel.getByRole("textbox").press("Enter");
  await expect(panel).toBeHidden();
  await expect(modelPicker(page)).toContainText("Configured model");
  await expect(permissions).toHaveText("Full access");
  await expect(editor).toHaveValue("Cobalt");
  await expect(editor).toBeFocused();
  await expect(log).toContainText("Orchid");
  await expect(page.getByRole("button", { name: "sample" })).toBeVisible();
  expect(await starts()).toBe(1);
  await editor.press("Enter");
  await expect(log).toContainText("Saffron");
  await switchModel(page, "Default model");
  await expect(permissions).toHaveText("Full access");
  expect(await starts()).toBe(2);
  await editor.fill("x".repeat(16000));
  await editor.press("Enter");
  await expect(page.getByRole("status")).toContainText("Shorten this message");
  expect((await editor.inputValue()).length).toBe(16000);
  await expect(log.getByRole("article")).toHaveCount(4);
  expect(await starts()).toBe(2);
  await send("Review", "Amber");
  await switchModel(page, "Configured model");
  await send("Finish", "Complete");
  await expect(log.getByRole("heading", { name: "Assistant" })).toHaveCount(4);
  await expect(log).not.toContainText("Current user request");
  await page.getByRole("button", { name: "New chat", exact: true }).click();
  await expect(log).toHaveCount(0);
  await send("Blank", "Empty");
  await switchModel(page, "Default model");
});

test("Pi works without ACP, streams, stops, and starts a fresh conversation", async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 480 });
  await page.addInitScript(() => {
    type Channel = { id: number; onmessage(frame: object): void };
    let active: Channel | undefined;
    let exit: (reason: string) => void;
    let channel = 0;
    let count = 0;
    const emit = (event: object) =>
      active?.onmessage({ type: "stdout", line: JSON.stringify(event) });
    Object.assign(window, {
      isTauri: true,
      __KIPIVO_WEB_ORIGIN__: "https://app.example.test",
      __TAURI_INTERNALS__: {
        transformCallback: () => ++channel,
        async invoke(
          command: string,
          args: {
            channelId: number;
            launch: object;
            events: Channel;
            line: string;
          },
        ) {
          if (command === "load_token") return null;
          if (command === "new_chat") {
            if (active) throw "CHAT_BUSY";
            return null;
          }
          if (command === "start_agent") {
            if (active || JSON.stringify(args.launch) !== '{"kind":"pi","access":"readOnly"}')
              throw "PROCESS_FAILED";
            active = args.events;
            count = 0;
            active.onmessage({ type: "ready", cwd: "/private" });
            return new Promise((_, reject) => {
              exit = reject;
            });
          }
          if (!active || args.channelId !== active.id) throw "CHAT_UNAVAILABLE";
          if (command === "stop_reply") {
            active = undefined;
            exit("STOPPED");
            return true;
          }
          if (command !== "write_agent") throw "CHAT_UNAVAILABLE";
          const { type, id } = JSON.parse(args.line);
          emit({ type: "response", command: type, id, success: true });
          if (type === "abort") {
            emit({ type: "agent_settled", aborted: true });
          } else if (type === "prompt") {
            count++;
            emit({ type: "tool_execution_start", args: { path: "/private" } });
            emit({
              type: "message_update",
              assistantMessageEvent: { type: "thinking_delta", delta: "private" },
            });
            for (const delta of ["Reply ", "**" + count + "**"])
              emit({
                type: "message_update",
                assistantMessageEvent: { type: "text_delta", delta },
              });
            if (count !== 2) {
              const content = [{ type: "text", text: "Reply **" + count + "**" }];
              emit({
                type: "message_end",
                message: { role: "assistant", stopReason: "stop", content },
              });
              emit({ type: "agent_end", messages: [] });
              emit({ type: "agent_settled", aborted: false });
            }
          } else throw "CHAT_UNAVAILABLE";
          return null;
        },
      },
    });
  });
  await page.goto("/");
  const selector = modelPicker(page);
  const input = page.getByRole("textbox", { name: "Message" });
  await page.getByRole("textbox").fill("Draft");
  await expect(selector).toBeEnabled();
  await switchModel(page, "Configured model");
  await expect(input).toHaveValue("Draft");
  await expect(input).toBeFocused();
  await expect(page.getByRole("button", { name: /File permissions/ })).toHaveText("Read-only");
  await expect(page.getByText(/Relevant files and messages/)).toBeInViewport({ ratio: 1 });
  await input.press("Enter");
  const stream = page.getByRole("log");
  await expect(stream.getByRole("heading", { name: "Assistant" })).toBeVisible();
  await expect(stream.locator("strong")).toHaveText(["1"]);
  await input.fill("Follow up");
  await input.press("Enter");
  await expect(stream.locator("strong")).toHaveText(["1", "2"]);
  await expect(selector).toBeDisabled();
  await input.press("Escape");
  await expect(page.getByRole("alert")).toContainText("Stopped.");
  await input.fill("Continue");
  await input.press("Enter");
  await expect(stream.locator("strong")).toHaveText(["1", "2", "3"]);
  await expect(stream).not.toContainText("private");
  await page.getByRole("button", { name: "New chat", exact: true }).click();
  await expect(stream).toHaveCount(0);
  await expect(selector).toHaveText("Configured model");
  await input.fill("Fresh");
  await input.press("Enter");
  await expect(stream.locator("strong")).toHaveText(["1"]);
  await setPreference(page, "简体中文");
  await expect(page.getByRole("textbox", { name: "发送消息" })).toBeVisible();
  await expect(page.getByRole("button", { name: /文件权限/ })).toHaveText("只读");
  await switchModel(page, "默认模型");
  await expect(stream).toContainText("Fresh");
  await expect(stream.locator("strong")).toHaveText(["1"]);
  await expect(stream).not.toContainText("Follow up");
  await expect(page.getByRole("textbox", { name: "发送消息" })).toBeFocused();
});

test("a missing Pi installation gives localized setup guidance and leaves other agents usable", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.addInitScript(() => {
    Object.assign(window, {
      isTauri: true,
      __KIPIVO_WEB_ORIGIN__: "https://app.example.test",
      __TAURI_INTERNALS__: {
        transformCallback: () => 1,
        async invoke(command: string) {
          if (command === "start_agent") throw "PROCESS_UNAVAILABLE";
          return null;
        },
      },
    });
  });
  await page.goto("/");
  await switchModel(page, "Configured model");
  const input = page.getByRole("textbox", { name: "Message" });
  await input.fill("Test");
  await input.press("Enter");
  await expect(page.getByRole("alert")).toContainText("Check your local installation");
  await expect(page.getByRole("alert")).not.toContainText(/\b(Pi|Codex|ACP)\b/);
  await setPreference(page, "简体中文");
  await expect(page.getByRole("alert")).toContainText("请检查本地安装");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.getByRole("button", { name: "编辑提问" }).click();
  await switchModel(page, "默认模型");
  await expect(page.getByRole("textbox", { name: "发送消息" })).toHaveValue("Test");
});

test("a configured ACP agent hands off only completed turns from the current project", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.addInitScript(() => {
    type Channel = { id: number; onmessage(frame: object): void };
    let active: Channel | undefined;
    let end: (reason: string) => void;
    let channel = 0;
    let prompt: number | undefined;
    let count = 0;
    let picks = 0;
    let folder: string | null = null;
    const reply = (body: object) =>
      active?.onmessage({ type: "stdout", line: JSON.stringify({ jsonrpc: "2.0", ...body }) });
    const chunk = (text: string) =>
      reply({
        method: "session/update",
        params: {
          sessionId: "agent-session",
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
        },
      });
    Object.assign(window, {
      isTauri: true,
      __KIPIVO_EXTERNAL_AGENT__: true,
      __KIPIVO_WEB_ORIGIN__: "https://app.example.test",
      __TAURI_INTERNALS__: {
        transformCallback: () => ++channel,
        async invoke(
          command: string,
          args: {
            channelId: number;
            launch: { kind: string; resume: string | null; prompt: string };
            events: Channel;
            line: string;
          },
        ) {
          if (command === "load_token") return null;
          if (command === "choose_folder") {
            if (++picks === 1) return null;
            // The native picker closes an idle process only on confirmation.
            active = undefined;
            end("STOPPED");
            return (folder = "example");
          }
          if (command === "new_chat") {
            if (active) throw "CHAT_BUSY";
            return folder;
          }
          if (command === "start_agent") {
            if (active) throw "CHAT_BUSY";
            if (args.launch.kind === "codex") {
              const { prompt, resume } = args.launch;
              if (
                resume !== null ||
                !prompt.includes("Use the new folder") ||
                !prompt.includes("Turn 1") ||
                !prompt.endsWith("New") ||
                /Preserve draft|Turn [23]|agent-session/.test(prompt)
              )
                throw "PROCESS_FAILED";
              const output = (record: object) =>
                args.events.onmessage({ type: "stdout", line: JSON.stringify(record) });
              output({ type: "thread.started", thread_id: "aa-11" });
              output({
                type: "item.completed",
                item: { type: "agent_message", text: "Received prior turn" },
              });
              output({ type: "turn.completed" });
              return 3;
            }
            if (args.launch.kind !== "external") throw "PROCESS_FAILED";
            count = 0;
            active = args.events;
            active.onmessage({ type: "ready", cwd: folder ? "/example" : "/scratch" });
            return new Promise((_, reject) => {
              end = reject;
            });
          }
          if (!active || active.id !== args.channelId) throw "CHAT_UNAVAILABLE";
          if (command === "stop_reply") {
            active = undefined;
            end("STOPPED");
            return true;
          }
          if (command !== "write_agent") throw new Error("Unexpected command");
          const { method, id, params } = JSON.parse(args.line);
          if (method === "initialize")
            reply({
              id,
              result: { protocolVersion: params.protocolVersion, agentCapabilities: {} },
            });
          else if (method === "session/new") {
            if (params.cwd !== (folder ? "/example" : "/scratch")) throw "PROCESS_FAILED";
            reply({ id, result: { sessionId: "agent-session" } });
          } else if (params.sessionId !== "agent-session") throw "PROCESS_FAILED";
          else if (method === "session/prompt") {
            prompt = id;
            count++;
            chunk("Turn ");
            chunk(String(count));
            if (count !== 2) reply({ id, result: { stopReason: "end_turn" } });
          } else if (method === "session/cancel")
            reply({ id: prompt, result: { stopReason: "cancelled" } });
          else throw new Error("Unexpected ACP method");
          return null;
        },
      },
    });
  });
  await page.goto("/");
  const selector = modelPicker(page);
  const input = page.getByRole("textbox");
  await expect(selector).toHaveText("Default model");
  await input.fill("Preserve draft");
  await switchModel(page, "External model");
  await expect(page.getByRole("textbox", { name: "Message" })).toHaveValue("Preserve draft");
  await expect(page.getByText("Read-only")).toHaveCount(0);
  await expect(page.getByText(/may read or edit files/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await input.press("Enter");
  const stream = page.getByRole("log");
  await expect(stream.getByText("Turn 1")).toBeVisible();
  await expect(stream.getByRole("heading", { name: "Assistant", exact: true })).toHaveCount(1);
  await page.getByRole("button", { name: "Choose folder" }).click();
  await expect(stream.getByText("Turn 1")).toBeVisible();
  await input.fill("Stop");
  // The editor stays writable until the asynchronous picker closes.
  await expect(page.getByRole("button", { name: "Send message" })).toBeEnabled();
  await input.press("Enter");
  await expect(stream.getByText("Turn 2")).toBeVisible();
  await expect(selector).toBeDisabled();
  await input.press("Escape");
  await expect(page.getByRole("alert")).toContainText("Stopped.");
  await input.fill("Continue");
  await input.press("Enter");
  await expect(stream.getByText("Turn 3")).toBeVisible();
  await input.fill("Use the new folder");
  await page.getByRole("button", { name: "Choose folder" }).click();
  await expect(stream).toHaveCount(0);
  await expect(input).toHaveValue("Use the new folder");
  await expect(page.getByRole("button", { name: "example" })).toBeEnabled();
  await input.press("Enter");
  await expect(stream.getByText("Turn 1")).toBeVisible();
  await expect(stream.getByText("Turn 3")).toHaveCount(0);
  await setPreference(page, "简体中文");
  await expect(page.getByText(/可能读写本地文件/)).toBeVisible();
  await switchModel(page, "默认模型");
  await expect(page.getByText("只读")).toBeVisible();
  await expect(page.getByRole("button", { name: "example" })).toBeEnabled();
  await expect(stream).toContainText("Turn 1");
  await input.fill("New");
  await input.press("Enter");
  await expect(stream).toContainText("Received prior turn");
});

test("reloading a busy chat blocks sends until the previous project and thread are cleared", async ({
  page,
}) => {
  await page.addInitScript(() => {
    // Only the synthetic native state survives a reload.
    const host = sessionStorage;
    let firstStop = true;
    Object.assign(window, {
      isTauri: true,
      __KIPIVO_WEB_ORIGIN__: "https://app.example.test",
      __TAURI_INTERNALS__: {
        transformCallback: () => 1,
        async invoke(
          command: string,
          args: {
            clearFolder: boolean;
            channelId: number | null;
            events: { onmessage(event: object): void };
          },
        ) {
          if (command === "load_token") return null;
          if (command === "new_chat") {
            host.opens = String(Number(host.opens ?? 0) + 1);
            if (host.running) throw "CHAT_BUSY";
            delete host.thread;
            if (args.clearFolder) delete host.folder;
            return host.folder ?? null;
          }
          if (command === "choose_folder") return (host.folder = "previous");
          if (command === "stop_reply" && args.channelId === null) {
            if (firstStop) {
              firstStop = false;
              throw new Error("private stop failure");
            }
            await new Promise((resolve) =>
              window.addEventListener("finish-previous", resolve, { once: true }),
            );
            delete host.running;
            return true;
          }
          if (command !== "start_agent") throw new Error("Unexpected command");
          host.sends = String(Number(host.sends ?? 0) + 1);
          const output = (record: object) =>
            args.events.onmessage({ type: "stdout", line: JSON.stringify(record) });
          output({ type: "thread.started", thread_id: "bb-22" });
          if (host.folder || host.thread) {
            host.running = "yes";
            host.thread = "previous";
            output({ type: "item.started", item: { type: "command_execution" } });
            return new Promise(() => {});
          }
          output({
            type: "item.completed",
            item: { type: "agent_message", text: "Fresh scratch context" },
          });
          output({ type: "turn.completed" });
          return 3;
        },
      },
    });
  });
  const input = page.getByRole("textbox");
  const send = page.getByRole("button", { name: "Send message" });
  const folder = page.getByRole("button", { name: "Choose folder" });
  const retry = page.getByRole("button", { name: "Stop previous reply and retry" });
  await page.setViewportSize({ width: 480, height: 448 });
  await page.goto("/");
  await folder.click();
  await input.fill("First turn");
  await send.click();
  await expect(page.getByText("Using a tool…")).toBeVisible();
  await page.reload();
  await expect(retry).toBeVisible();
  await expect(folder).toBeDisabled();
  const draft = "Fresh turn\n".repeat(12);
  await input.fill(draft);
  await input.press("Enter");
  await expect(send).toBeDisabled();
  await expect(retry).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("heading")).toBeInViewport({ ratio: 1 });
  await retry.click();
  await expect(page.getByRole("alert")).toContainText("Couldn’t stop the reply");
  await expect(page.getByText("private stop failure")).toHaveCount(0);
  await retry.click();
  await expect(page.getByText("Opening a new chat…")).toBeVisible();
  await input.press("Enter");
  await expect(send).toBeDisabled();
  expect(await page.evaluate(() => sessionStorage.sends)).toBe("1");
  await page.evaluate(() => window.dispatchEvent(new Event("finish-previous")));
  await expect(folder).toBeEnabled();
  await expect(input).toHaveValue(draft);
  // One open per mount, even in Strict Mode, then one successful retry.
  expect(await page.evaluate(() => sessionStorage.opens)).toBe("3");
  await send.click();
  await expect(page.getByRole("log")).toContainText("Fresh scratch context");
});

test("new chat clears only the draft that existed when the reset began", async ({ page }) => {
  await page.addInitScript(() => {
    Object.assign(window, {
      isTauri: true,
      __KIPIVO_WEB_ORIGIN__: "https://app.example.test",
      __TAURI_INTERNALS__: {
        async invoke(command: string, args: { clearFolder: boolean }) {
          if (command === "load_token") return null;
          if (command !== "new_chat") throw new Error("Unexpected command");
          if (!args.clearFolder) {
            await new Promise((resolve) =>
              window.addEventListener("finish-reset", resolve, { once: true }),
            );
          }
          return null;
        },
      },
    });
  });
  await page.goto("/");
  const draft = page.getByRole("textbox");
  const reset = page.getByRole("button", { name: "New chat", exact: true });
  const send = page.getByRole("button", { name: "Send message" });
  const finishReset = () => page.evaluate(() => window.dispatchEvent(new Event("finish-reset")));
  await draft.fill("Old draft");
  await reset.click();
  await expect(send).toBeDisabled();
  await draft.fill("Typed during reset");
  await finishReset();
  await expect(page.getByRole("button", { name: "Choose folder" })).toBeEnabled();
  await expect(draft).toHaveValue("Typed during reset");
  await expect(send).toBeEnabled();

  // Re-entering the same text is still a new edit.
  await reset.click();
  await expect(send).toBeDisabled();
  await draft.clear();
  await draft.pressSequentially("Typed during reset");
  await finishReset();
  await expect(send).toBeEnabled();
  await expect(draft).toHaveValue("Typed during reset");

  await reset.click();
  await finishReset();
  await expect(draft).toHaveValue("");
});

test("an unexpected startup failure keeps the draft and offers a safe retry", async ({ page }) => {
  await page.addInitScript(() => {
    let failed = false;
    Object.assign(window, {
      isTauri: true,
      __KIPIVO_WEB_ORIGIN__: "https://app.example.test",
      __TAURI_INTERNALS__: {
        async invoke(command: string) {
          if (command === "load_token") return null;
          if (command !== "new_chat") throw new Error("Unexpected command");
          if (failed) return null;
          failed = true;
          throw "private initialization details";
        },
      },
    });
  });
  await page.goto("/");
  await expect(page.getByRole("alert")).toContainText("Couldn’t open the chat");
  await expect(page.getByText("private initialization details")).toHaveCount(0);
  await page.getByRole("textbox").fill("Draft");
  await setPreference(page, "简体中文");
  const send = page.getByRole("button", { name: "发送消息" });
  await expect(send).toBeDisabled();
  await page.getByRole("button", { name: "重试", exact: true }).click();
  await expect(send).toBeEnabled();
  await expect(page.getByRole("textbox")).toHaveValue("Draft");
});

test("stopping during channel delivery preserves success and a failed stop can be retried", async ({
  page,
}) => {
  await page.addInitScript(() => {
    type Events = { id: number; onmessage(event: object): void };
    let nextChannel = 0;
    let channel: Events;
    const output = (record: object) =>
      channel.onmessage({ type: "stdout", line: JSON.stringify(record) });
    let cancel: (() => void) | undefined;
    let rejectStop = true;
    Object.assign(window, {
      isTauri: true,
      __KIPIVO_WEB_ORIGIN__: "https://app.example.test",
      __TAURI_INTERNALS__: {
        transformCallback: () => ++nextChannel,
        async invoke(
          command: string,
          args: { channelId: number; events: Events; launch: { prompt: string } },
        ) {
          if (command === "load_token") return null;
          if (command === "new_chat") return null;
          if (command === "start_agent") {
            channel = args.events;
            output({ type: "thread.started", thread_id: "cc-11" });
            output({ type: "item.started", item: { type: "command_execution" } });
            // The host has finished. Hold the last channel event until the stop button is clicked.
            if (args.launch.prompt === "First") return 4;
            return new Promise((_, reject) => {
              cancel = () => reject("STOPPED");
            });
          }
          if (command !== "stop_reply" || args.channelId !== channel.id)
            throw new Error("Wrong channel");
          if (!cancel) {
            output({
              type: "item.completed",
              item: { type: "agent_message", text: "Completed answer" },
            });
            output({ type: "turn.completed" });
            return false;
          }
          if (rejectStop) {
            rejectStop = false;
            throw new Error("Unexpected IPC failure");
          }
          output({
            type: "item.completed",
            item: { type: "agent_message", text: "Cancelled answer" },
          });
          cancel();
          return true;
        },
      },
    });
  });
  await page.goto("/");
  const text = page.getByRole("textbox");
  const stop = page.getByRole("button", { name: "Stop reply" });
  const send = page.getByRole("button", { name: "Send message" });
  await text.fill("First");
  await send.click();
  await stop.click();
  await expect(page.getByRole("log")).toContainText("Completed answer");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await text.fill("Second");
  await send.click();
  await stop.click();
  await expect(
    page.getByRole("status").filter({ hasText: "Couldn’t stop the reply" }),
  ).toBeVisible();
  await stop.click();
  await expect(page.getByRole("alert")).toContainText("Stopped.");
  await expect(page.getByRole("log")).not.toContainText("Cancelled answer");
  await expect(page.getByRole("log")).toContainText("Completed answer");
});

// Simulate only native capabilities. Device requests use the same Better Auth client as Tauri.
async function desktopHost(page: Page, origin: string | null = "https://app.example.test") {
  let stored: string | null = null;
  let provisional: { id: number | null; token: string } | undefined;
  const host = {
    opened: [] as string[],
    reads: 0,
    writes: 0,
    confirmations: 0,
    async confirm() {},
    hasCredential: () => stored !== null,
    async load(): Promise<string | null | false> {
      return stored;
    },
    async save(value: string) {
      stored = value;
      return true;
    },
    async remove(value: string) {
      if (stored === value) stored = null;
      return true;
    },
  };
  await page.exposeFunction(
    "nativeCall",
    async (command: string, args: { token: string; url: string; writeId: number }) => {
      switch (command) {
        case "new_chat":
          return null;
        case "load_token":
          host.reads++;
          if (provisional) {
            provisional.id = null;
            if (!(await host.remove(provisional.token))) return false;
            provisional = undefined;
          }
          return host.load();
        case "save_token": {
          if (stored !== null || provisional) return false;
          const id = ++host.writes;
          provisional = { id, token: args.token };
          if (await host.save(args.token)) return id;
          provisional = undefined;
          return false;
        }
        case "confirm_token_save":
          if (provisional?.id !== args.writeId) return false;
          host.confirmations++;
          provisional = undefined;
          await host.confirm();
          return null;
        case "delete_token":
          if (stored !== args.token) return null;
          if (provisional?.token === args.token) provisional.id = null;
          if (!(await host.remove(args.token))) return false;
          if (provisional?.token === args.token) provisional = undefined;
          return true;
        case "plugin:opener|open_url":
          host.opened.push(args.url);
          return null;
        default:
          throw new Error("Unexpected native command");
      }
    },
  );
  await page.addInitScript((origin) => {
    const { nativeCall } = window as unknown as {
      nativeCall: (name: string, args: object) => Promise<unknown>;
    };
    Object.assign(window, {
      isTauri: true,
      __KIPIVO_WEB_ORIGIN__: origin,
      __TAURI_INTERNALS__: {
        async invoke(command: string, args: object) {
          const result = await nativeCall(command, args);
          if (result === false) throw "ACCOUNT_STORAGE";
          if (command === "delete_token") return result === true;
          return result;
        },
      },
    });
  }, origin);
  return host;
}

async function mockAuth(page: Page) {
  const state = { online: true, expired: false, revoke: true, issued: 0, polls: 0, revoked: 0 };
  await page.route("https://app.example.test/api/auth/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const headers = { "Access-Control-Allow-Origin": "http://127.0.0.1:1420" };
    if (path.endsWith("/device/code")) {
      state.issued++;
      return route.fulfill({
        headers,
        json: {
          user_code: "ABCDEFGH",
          device_code: "private-example",
          interval: 5,
          expires_in: 600,
          verification_uri_complete: "https://other.example.test/",
        },
      });
    }
    if (path.endsWith("/device/token")) {
      state.polls++;
      return route.fulfill({ headers, json: { access_token: "example" } });
    }
    if (path.endsWith("/get-session")) {
      if (!state.online) return route.abort();
      if (state.expired)
        return route.fulfill({ headers, contentType: "application/json", body: "null" });
      if (route.request().headers().authorization === "Bearer replacement")
        return route.fulfill({
          headers,
          json: { user: { id: "user-b", name: "Grace", email: "grace@example.test" } },
        });
      return route.fulfill({
        headers,
        json: { user: { id: "user-a", name: "Ada", email: "ada@example.test" } },
      });
    }
    if (path.endsWith("/sign-out")) {
      state.revoked++;
      if (!state.revoke) return route.abort();
      return route.fulfill({ headers, json: { success: true } });
    }
    throw new Error("Unexpected auth path");
  });
  return state;
}

test("an unconfigured build keeps chat available without touching the keyring", async ({
  page,
}) => {
  const host = await desktopHost(page, null);
  await page.goto("/");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("no valid Kipivo web address");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("textbox")).toBeEnabled();
  expect(host.reads).toBe(0);
});

test("cancelling a slow credential prompt keeps the draft until the saved account is verified", async ({
  page,
}) => {
  await page.setViewportSize({ width: 480, height: 480 });
  const host = await desktopHost(page);
  await mockAuth(page);
  const gate = Promise.withResolvers<string>();
  host.load = async () => (host.reads === 1 ? null : gate.promise);
  await page.goto("/");
  const draft = page.getByRole("textbox");
  await draft.fill("Keep editing");
  const signIn = page.getByRole("button", { name: "Sign in", exact: true });
  await expect(signIn).toBeEnabled();
  await signIn.press("Enter");
  await expect.poll(() => host.reads).toBe(2);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(draft).toHaveValue("Keep editing");
  await draft.fill("Still available");
  gate.resolve("example");
  await expect(signIn).toBeEnabled();
  await expect(draft).toHaveValue("Still available");
  await signIn.click();
  await expect(page.getByRole("dialog")).toContainText("ada@example.test");
  await page.keyboard.press("Escape");
  await expect(draft).toHaveValue("");
  expect(host.opened).toHaveLength(0);
});

test("cancellation stops polling without a round trip to the host", async ({ page }) => {
  await page.clock.install();
  const host = await desktopHost(page);
  const auth = await mockAuth(page);
  await page.goto("/");
  const signIn = page.getByRole("button", { name: "Sign in", exact: true });
  await signIn.click();
  await expect(page.getByText("ABCD-EFGH")).toBeVisible();
  await expect
    .poll(() => host.opened)
    .toEqual(["https://app.example.test/device?user_code=ABCDEFGH"]);
  const before = host.reads;
  await page.getByRole("button", { name: "Cancel sign-in" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.clock.fastForward(10_000);
  await expect(signIn).toBeEnabled();
  expect(auth.polls).toBe(0);
  expect(host.reads).toBe(before);
  expect(host.writes).toBe(0);
});

test("Escape interrupts a delayed code request without opening the system browser", async ({
  page,
}) => {
  const host = await desktopHost(page);
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  await page.route("**/api/auth/device/code", async (route) => {
    started.resolve();
    await finish.promise;
    await route.fulfill({
      json: { user_code: "ABCDEFGH", device_code: "private-example", interval: 5, expires_in: 600 },
    });
  });
  await page.goto("/");
  const signIn = page.getByRole("button", { name: "Sign in", exact: true });
  await signIn.click();
  await started.promise;
  await expect(page.getByRole("button", { name: "Cancel sign-in" })).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  finish.resolve();
  await expect(signIn).toBeEnabled();
  expect(host.opened).toHaveLength(0);
});

test("cancelled sign-in preserves a guest draft and verified sign-in clears it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 480, height: 480 });
  await page.clock.install();
  const host = await desktopHost(page);
  const auth = await mockAuth(page);
  await page.route("**/api/auth/device/token", async (route) => {
    if (auth.issued === 1) return route.abort();
    if (auth.issued === 2) return route.fulfill({ status: 400, json: { error: "access_denied" } });
    return route.fallback();
  });
  await page.goto("/");
  const draft = page.getByRole("textbox");
  await draft.fill("Keep this draft");
  const signIn = page.getByRole("button", { name: "Sign in", exact: true });
  await expect(signIn).toBeEnabled();
  await signIn.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("ABCD-EFGH");
  await expect(dialog).toContainText("https://app.example.test/device");
  await page.clock.fastForward(5100);
  await expect(dialog).toContainText("retry automatically");
  await expect(dialog).toContainText("ABCD-EFGH");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(draft).toHaveValue("Keep this draft");
  await signIn.click();
  await expect(dialog).toContainText("ABCD-EFGH");
  await page.clock.fastForward(5100);
  await expect(dialog.getByRole("alert")).toContainText("declined");
  await dialog.getByRole("button", { name: "Sign in" }).click();
  await expect(dialog).toContainText("ABCD-EFGH");
  await page.clock.fastForward(5100);
  await expect(dialog).toContainText("ada@example.test");
  await page.keyboard.press("Escape");
  await expect(draft).toHaveValue("");
  await page.reload();
  const profile = page.getByRole("button", { name: /ada@example.test/ });
  await expect(profile).toBeVisible();
  await setPreference(page, "简体中文");
  await profile.click();
  await dialog.getByRole("button", { name: "退出桌面端登录" }).click();
  await expect(dialog).toHaveCount(0);
  expect(host.hasCredential()).toBe(false);
  expect(auth.revoked).toBe(1);
  await page.reload();
  await expect(page.getByRole("button", { name: "登录", exact: true })).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(480);
});

test("sign-out refreshes a different account saved by another instance without revoking it", async ({
  page,
}) => {
  const host = await desktopHost(page);
  const auth = await mockAuth(page);
  await host.save("example");
  await page.goto("/");
  const profile = page.getByRole("button", { name: /ada@example.test/ });
  await expect(profile).toBeEnabled();
  const checked = page.waitForResponse("**/api/auth/get-session");
  await profile.click();
  await checked;
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("ada@example.test");
  await host.save("replacement");
  await dialog.getByRole("button", { name: "Sign out of desktop" }).click();
  await expect(dialog).toContainText("grace@example.test");
  await expect(dialog.getByRole("alert")).toContainText("saved session changed");
  expect(auth.revoked).toBe(0);
  expect(host.hasCredential()).toBe(true);
  await page.reload();
  await expect(page.getByRole("button", { name: /grace@example.test/ })).toBeEnabled();
});

test("expired credentials leave the user signed out even if local cleanup fails", async ({
  page,
}) => {
  const host = await desktopHost(page);
  const auth = await mockAuth(page);
  await host.save("example");
  await page.goto("/");
  const profile = page.getByRole("button", { name: /ada@example.test/ });
  await expect(profile).toBeEnabled();
  auth.expired = true;
  host.remove = async () => false;
  await profile.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("alert")).toContainText("Your session ended");
  await expect(dialog).not.toContainText("ada@example.test");
  await expect(dialog.getByRole("button", { name: "Sign out of desktop" })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Continue sign-in" }).click();
  await expect(dialog).toContainText("ABCD-EFGH");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeEnabled();
  expect(auth.revoked).toBe(0);
});

for (const blocked of [false, true]) {
  test(`cancelling an unacknowledged write survives reload with cleanup ${blocked ? "blocked" : "available"}`, async ({
    page,
  }) => {
    await page.clock.install();
    const host = await desktopHost(page);
    const auth = await mockAuth(page);
    const written = Promise.withResolvers<void>();
    const reply = Promise.withResolvers<boolean>();
    const { save, remove } = host;
    host.save = async (token) => {
      await save(token);
      written.resolve();
      return reply.promise;
    };
    let attempts = 0;
    host.remove = async (token) => {
      attempts++;
      return blocked ? false : remove(token);
    };
    await page.goto("/");
    const signIn = page.getByRole("button", { name: "Sign in", exact: true });
    await signIn.click();
    await expect(page.getByText("ABCD-EFGH")).toBeVisible();
    await page.clock.fastForward(5100);
    await written.promise;
    await page.keyboard.press("Escape");
    await expect(signIn).toBeEnabled();
    await expect.poll(() => auth.revoked).toBe(1);
    await expect.poll(() => attempts).toBe(1);
    expect(host.hasCredential()).toBe(blocked);
    await page.reload();
    reply.resolve(true);
    await expect(signIn).toBeEnabled();
    expect(host.confirmations).toBe(0);
    if (blocked) {
      expect(attempts).toBe(2);
      expect(host.hasCredential()).toBe(true);
      await signIn.click();
      await expect(page.getByRole("alert")).toContainText("credential store");
      await expect(page.getByRole("dialog")).not.toContainText("ada@example.test");
      host.remove = remove;
      await page.reload();
      await expect(signIn).toBeEnabled();
    }
    expect(host.hasCredential()).toBe(false);
  });
}

test("final storage confirmation cannot be dismissed as a cancelled sign-in", async ({ page }) => {
  await page.clock.install();
  await page.setViewportSize({ width: 480, height: 480 });
  const host = await desktopHost(page);
  const auth = await mockAuth(page);
  const reply = Promise.withResolvers<void>();
  host.confirm = () => reply.promise;
  host.remove = async () => false;
  auth.revoke = false;
  await page.goto("/");
  await page.getByRole("button", { name: "Sign in", exact: true }).press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("button", { name: "Cancel sign-in" })).toBeEnabled();
  await page.clock.fastForward(5100);
  await expect.poll(() => host.confirmations).toBe(1);
  await expect(dialog).toContainText("Finishing sign-in");
  await expect(dialog.getByRole("button", { name: "Cancel sign-in" })).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Close" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  reply.resolve();
  await expect(dialog).toContainText("ada@example.test");
  await page.reload();
  await expect(page.getByRole("button", { name: /ada@example.test/ })).toBeEnabled();
  expect(auth.revoked).toBe(0);
});

test("an offline session can recover, explain temporary storage and sign out locally", async ({
  page,
}) => {
  await page.clock.install();
  const host = await desktopHost(page);
  const auth = await mockAuth(page);
  auth.online = false;
  host.save = async () => false;
  await page.goto("/");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("ABCD-EFGH");
  await page.clock.fastForward(5100);
  await expect(dialog).toContainText("Couldn’t verify");
  auth.online = true;
  await dialog.getByRole("button", { name: "Retry" }).click();
  await expect(dialog).toContainText("after quitting Kipivo");
  await dialog.getByRole("button", { name: "Done" }).click();
  await page.getByRole("button", { name: /ada@example.test/ }).click();
  auth.revoke = false;
  await dialog.getByRole("button", { name: "Sign out of desktop" }).click();
  await expect(dialog.getByRole("alert")).toContainText("couldn’t revoke");
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeEnabled();
});

test("focus refreshes are throttled and a dismissed credential prompt waits for an explicit retry", async ({
  page,
}) => {
  await page.clock.install();
  const host = await desktopHost(page);
  await mockAuth(page);
  const prompt = Promise.withResolvers<false>();
  host.load = async () => (host.reads === 2 ? prompt.promise : "example");
  await page.goto("/");
  const profile = page.getByRole("button", { name: /ada@example.test/ });
  const focus = () => page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(profile).toBeEnabled();
  await focus();
  expect(host.reads).toBe(1);
  await page.clock.fastForward(31_000);
  await focus();
  await expect.poll(() => host.reads).toBe(2);
  await page.clock.fastForward(31_000);
  await focus();
  expect(host.reads).toBe(2);
  prompt.resolve(false);
  await expect(page.locator('dialog [role="alert"]')).toContainText("Unlock");
  await page.clock.fastForward(31_000);
  await focus();
  expect(host.reads).toBe(2);
  const restored = page.waitForResponse("**/api/auth/get-session");
  await profile.click();
  await restored;
  await expect.poll(() => host.reads).toBe(3);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.clock.fastForward(31_000);
  await focus();
  await expect.poll(() => host.reads).toBe(4);
});

for (const offline of [true, false]) {
  test(`failed credential deletion preserves the ${offline ? "offline" : "signed-in"} account`, async ({
    page,
  }) => {
    const host = await desktopHost(page);
    const auth = await mockAuth(page);
    auth.online = !offline;
    await host.save("example");
    const remove = host.remove;
    host.remove = async () => false;
    await page.goto("/");
    const profile = page.getByRole("button", {
      name: offline ? "Kipivo account" : /ada@example.test/,
    });
    await profile.click();
    const dialog = page.getByRole("dialog");
    const signOut = dialog.getByRole("button", { name: "Sign out of desktop" });
    await signOut.click();
    await expect(dialog.getByRole("alert")).toContainText("Couldn’t remove the saved session");
    await expect(signOut).toBeEnabled();
    expect(auth.revoked).toBe(0);
    if (offline) await expect(dialog.getByRole("button", { name: "Retry" })).toBeEnabled();
    await page.keyboard.press("Escape");
    await expect(page.locator('dialog [role="alert"]')).toHaveCount(0);
    host.remove = remove;
    await profile.click();
    await signOut.click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeEnabled();
    expect(auth.revoked).toBe(1);
  });
}

test("an unreadable local session offers permission guidance in both languages", async ({
  page,
}) => {
  const host = await desktopHost(page, "http://127.0.0.1:4310");
  host.load = async () => false;
  await page.setViewportSize({ width: 480, height: 480 });
  await page.goto("/");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("alert")).toContainText("Check permissions");
  await page.keyboard.press("Escape");
  await setPreference(page, "简体中文");
  await page.reload();
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("检查访问权限");
  await expect(dialog.getByRole("button", { name: "继续登录" })).toBeInViewport();
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(host.writes).toBe(0);
});

test("a locked credential store permits temporary sign-in and late polls cannot undo cancellation", async ({
  page,
}) => {
  await page.clock.install();
  const host = await desktopHost(page);
  host.load = async () => false;
  const auth = await mockAuth(page);
  const polling = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  await page.route("**/api/auth/device/token", async (route) => {
    polling.resolve();
    await finish.promise;
    await route.fallback();
  });
  await page.goto("/");
  const signIn = page.getByRole("button", { name: "Sign in", exact: true });
  await signIn.click();
  await expect(page.getByRole("alert")).toContainText("credential store");
  await page.getByRole("button", { name: "Continue sign-in" }).click();
  await expect(page.getByText("ABCD-EFGH")).toBeVisible();
  await page.clock.fastForward(5100);
  await polling.promise;
  await page.getByRole("button", { name: "Cancel sign-in" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  finish.resolve();
  await expect.poll(() => auth.revoked).toBe(1);
  await expect(signIn).toBeEnabled();
  await expect(page.getByRole("button", { name: /ada@example.test/ })).toHaveCount(0);
  expect(host.writes).toBe(0);
});

test("the desktop client crosses the web proxy, restores a real device session and revokes only that session", async ({
  page,
  context,
}) => {
  const site = "http://127.0.0.1:4310";
  const host = await desktopHost(page, site);
  const email = `desktop-${crypto.randomUUID()}@example.test`;
  const signup = await withinAuthLimit(() =>
    context.request.post(site + "/api/auth/sign-up/email", {
      headers: { origin: site },
      data: { name: "Ada", email, password: crypto.randomUUID() },
    }),
  );
  expect(signup.status()).toBe(200);
  await page.goto("/");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect.poll(() => host.opened.length).toBe(1);
  const link = new URL(host.opened[0]!);
  expect(link.origin + link.pathname).toBe(site + "/device");
  const code = link.searchParams.get("user_code")!;
  const formatted = code.slice(0, 4) + "-" + code.slice(4);
  await expect(page.getByText(formatted)).toBeVisible();
  const browser = await context.newPage();
  await browser.goto(link.href);
  await expect(browser.getByText(formatted)).toBeVisible();
  await browser.getByRole("button", { name: "Codes match, sign in" }).press("Enter");
  await expect(browser.getByRole("status")).toContainText("Sign-in approved");
  await expect(page.getByRole("dialog")).toContainText(email, { timeout: 15_000 });
  expect(host.hasCredential()).toBe(true);
  await page.reload();
  await page.getByRole("button", { name: `Kipivo account for ${email}` }).click();
  await page.getByRole("button", { name: "Sign out of desktop" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(host.hasCredential()).toBe(false);
  const session = await context.request.get(site + "/api/auth/get-session");
  expect((await session.json())?.user?.email).toBe(email);
  await browser.close();
});
