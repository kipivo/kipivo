import { expect, test, type Page } from "@playwright/test";
import { withinAuthLimit } from "./auth-window.ts";

test.use({ locale: "en-US" });

test("preview allows drafting without claiming to have a native agent", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Explain code" }).click();
  const composer = page.getByRole("textbox", { name: "Message Codex" });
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
            prompt: string;
            events: { onmessage: (event: object) => void };
          },
        ) {
          if (command === "load_token") return status.promise;
          if (command === "choose_folder") return (folder = "example");
          if (command === "new_chat") return args.clearFolder ? (folder = null) : folder;
          if (command === "stop_reply") {
            if (!cancel) return false;
            cancel();
            return true;
          }
          if (command !== "send_message") throw new Error("Unexpected native command");
          status.resolve("example");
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
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "Choose folder" }).click();
  const text = page.getByRole("textbox");
  await text.fill("Read sum.ts");
  await text.press("Shift+Enter");
  await expect(text).toHaveValue("Read sum.ts\n");
  await text.press("Enter");
  const stream = page.getByRole("log");
  await expect(stream.locator("strong")).toHaveText("11");
  await expect(page.getByRole("button", { name: "Kipivo account" })).toBeEnabled();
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
      __KIPIVO_WEB_ORIGIN__: "https://app.example.test",
      __TAURI_INTERNALS__: {
        transformCallback: () => ++nextChannel,
        async invoke(command: string, args: { channelId: number; events: Events; prompt: string }) {
          if (command === "load_token") return null;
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
          json: { user: { name: "Grace", email: "grace@example.test" } },
        });
      return route.fulfill({ headers, json: { user: { name: "Ada", email: "ada@example.test" } } });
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

test("cancelling a slow credential prompt closes immediately and preserves the draft and saved session", async ({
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
  await signIn.click();
  await expect(page.getByRole("dialog")).toContainText("ada@example.test");
  await page.keyboard.press("Escape");
  await expect(draft).toHaveValue("Still available");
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

test("browser sign-in, cancellation, recovery and sign-out preserve the local draft", async ({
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
  await expect(draft).toHaveValue("Keep this draft");
  await page.reload();
  const profile = page.getByRole("button", { name: /ada@example.test/ });
  await expect(profile).toBeVisible();
  await page.getByRole("radio", { name: "简体中文" }).check();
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
