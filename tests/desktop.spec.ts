import { expect, test } from "@playwright/test";

test.use({ locale: "en-US" });

test("preview allows drafting without claiming to have a native agent", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Explain code" }).click();
  const composer = page.getByRole("textbox", { name: "Message Codex" });
  await expect(composer).toHaveValue(/Explain how/);
  await expect(page.getByRole("button", { name: "Copy prompt" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Send message" })).toHaveCount(0);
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
  await expect(page.getByText("只读")).toBeVisible();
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

// Exercise the webview boundary without using credentials or starting a model in CI.
// The opt-in Rust live test covers the actual CLI and its session IDs.
test("the desktop sends a draft, renders inert markdown, follows up and stops", async ({
  page,
}) => {
  await page.addInitScript(() => {
    let folder: string | null = null;
    let cancel: (() => void) | undefined;
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        transformCallback: () => 1,
        async invoke(
          command: string,
          args: {
            clearFolder: boolean;
            prompt: string;
            events: { onmessage: (event: object) => void };
          },
        ) {
          if (command === "choose_folder") return (folder = "example");
          if (command === "new_chat") return args.clearFolder ? (folder = null) : folder;
          if (command === "stop_reply") {
            if (!cancel) return false;
            cancel();
            return true;
          }
          if (command !== "send_message") throw new Error("Unexpected native command");
          args.events.onmessage({ type: "working" });
          if (args.prompt === "follow up") {
            await new Promise<void>((_, reject) => {
              cancel = () => reject("STOPPED");
            });
          } else {
            // Larger Tauri channel payloads may arrive after invoke() resolves.
            setTimeout(
              () =>
                args.events.onmessage({
                  type: "message",
                  text: "The sum is **11**. [Read more](https://example.test/) ![image](https://example.test/file)",
                }),
              30,
            );
            return 2;
          }
        },
      },
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Choose folder" }).click();
  const text = page.getByRole("textbox");
  await text.fill("Read sum.ts");
  await text.press("Shift+Enter");
  await expect(text).toHaveValue("Read sum.ts\n");
  await text.press("Enter");
  const stream = page.getByRole("log");
  await expect(stream.locator("strong")).toHaveText("11");
  await expect(stream.locator("img, a")).toHaveCount(0);
  await text.fill("follow up");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByRole("button", { name: "example" })).toBeDisabled();
  await page.getByRole("button", { name: "Stop reply" }).click();
  await expect(page.getByRole("alert")).toContainText("Stopped.");
  await page.getByRole("radio", { name: "简体中文" }).check();
  await expect(page.getByRole("alert")).toContainText("已停止。");
  await expect(stream).toContainText("The sum is");
  await expect(page.getByRole("button", { name: "复制回复" })).toBeVisible();
  await page.getByRole("button", { name: "编辑提问" }).click();
  await page.getByRole("radio", { name: "English" }).check();
  await expect(text).toHaveValue("follow up");
  await page.getByRole("button", { name: "New chat", exact: true }).click();
  await expect(stream).toHaveCount(0);
  await expect(page.getByRole("button", { name: "example" })).toBeVisible();
  await page.getByRole("button", { name: /Remove folder/ }).click();
  await expect(page.getByRole("button", { name: "Choose folder" })).toBeVisible();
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
          if (command !== "send_message") throw new Error("Unexpected command");
          host.sends = String(Number(host.sends ?? 0) + 1);
          if (host.folder || host.thread) {
            host.running = "yes";
            host.thread = "previous";
            args.events.onmessage({ type: "working" });
            return new Promise(() => {});
          }
          args.events.onmessage({ type: "message", text: "Fresh scratch context" });
          return 1;
        },
      },
    });
  });
  const input = page.getByRole("textbox");
  const send = page.getByRole("button", { name: "Send message" });
  const folder = page.getByRole("button", { name: "Choose folder" });
  const retry = page.getByRole("button", { name: "Stop previous reply and retry" });
  await page.setViewportSize({ width: 480, height: 480 });
  await page.goto("/");
  await folder.click();
  await input.fill("First turn");
  await send.click();
  await expect(page.getByText("Reading the project…")).toBeVisible();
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

test("an unexpected startup failure keeps the draft and offers a safe retry", async ({ page }) => {
  await page.addInitScript(() => {
    let failed = false;
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        async invoke(command: string) {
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
  await page.getByRole("radio", { name: "简体中文" }).check();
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
    let cancel: (() => void) | undefined;
    let rejectStop = true;
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        transformCallback: () => ++nextChannel,
        async invoke(command: string, args: { channelId: number; events: Events; prompt: string }) {
          if (command === "new_chat") return null;
          if (command === "send_message") {
            channel = args.events;
            channel.onmessage({ type: "working" });
            // The host has finished. Hold the last channel event until the stop button is clicked.
            if (args.prompt === "First") return 2;
            return new Promise((_, reject) => {
              cancel = () => reject("STOPPED");
            });
          }
          if (command !== "stop_reply" || args.channelId !== channel.id)
            throw new Error("Wrong channel");
          if (!cancel) {
            channel.onmessage({ type: "message", text: "Completed answer" });
            return false;
          }
          if (rejectStop) {
            rejectStop = false;
            throw new Error("Unexpected IPC failure");
          }
          channel.onmessage({ type: "message", text: "Cancelled answer" });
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
