import { expect, test } from "@playwright/test";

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
          if (command === "account_status") return { state: "signedOut" };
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
          if (command === "account_status") return { state: "signedOut" };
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
          if (command === "account_status") return { state: "signedOut" };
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
          if (command === "account_status") return { state: "signedOut" };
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

test("Escape interrupts a delayed code request without signing out a saved session", async ({
  page,
}) => {
  await page.addInitScript(() => {
    let finish: ((value: object) => void) | undefined;
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        async invoke(command: string) {
          if (command === "new_chat") return null;
          if (command === "account_status") return { state: "signedOut" };
          if (command === "start_sign_in") {
            return new Promise((resolve) => {
              finish = resolve;
            });
          }
          if (command === "cancel_sign_in") {
            finish?.({
              state: "pending",
              code: "ABCD2345",
              url: "https://example.test/device",
              retryMs: 5000,
              retrying: false,
            });
            return { state: "signedOut" };
          }
          throw new Error("Unexpected command");
        },
      },
    });
  });
  await page.goto("/");
  const signIn = page.getByRole("button", { name: "Sign in", exact: true });
  await signIn.click();
  await expect(page.getByRole("button", { name: "Cancel sign-in" })).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(signIn).toBeEnabled();
});

test("browser sign-in, cancellation, recovery and sign-out preserve the local draft", async ({
  page,
}) => {
  await page.setViewportSize({ width: 480, height: 480 });
  await page.addInitScript(() => {
    const signedOut = { state: "signedOut" };
    const pending = {
      state: "pending",
      code: "ABCDEFGH",
      url: "https://example.test/device",
      retryMs: 70,
      retrying: false,
    };
    const signedIn = {
      state: "signedIn",
      temporary: false,
      user: { name: "Ada", email: "ada@example.test" },
    };
    let waiting = false;
    let attempts = 0;
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        async invoke(command: string) {
          if (command === "new_chat") return null;
          if (command === "start_sign_in") {
            attempts++;
            waiting = true;
            return pending;
          }
          if (command === "account_status") {
            if (waiting && attempts === 2) {
              waiting = false;
              throw "ACCOUNT_DENIED";
            }
            if (waiting && attempts === 3) {
              waiting = false;
              sessionStorage.authorized = "yes";
            }
            return waiting
              ? { ...pending, retrying: true }
              : sessionStorage.authorized
                ? signedIn
                : signedOut;
          }
          if (command === "cancel_sign_in" || command === "sign_out") {
            waiting = false;
            if (command === "sign_out") delete sessionStorage.authorized;
            return signedOut;
          }
          throw new Error("Unexpected command");
        },
      },
    });
  });
  await page.goto("/");
  const draft = page.getByRole("textbox");
  await draft.fill("Keep this draft");
  const signIn = page.getByRole("button", { name: "Sign in", exact: true });
  await signIn.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("ABCD-EFGH");
  await expect(dialog).toContainText("https://example.test/device");
  await expect(dialog).toContainText("retry automatically");
  await expect(dialog).toContainText("ABCD-EFGH");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(draft).toHaveValue("Keep this draft");
  await signIn.click();
  await expect(dialog.getByRole("alert")).toContainText("declined");
  await dialog.getByRole("button", { name: "Sign in" }).click();
  await expect(dialog).toContainText("ada@example.test");
  await page.keyboard.press("Escape");
  await expect(draft).toHaveValue("Keep this draft");
  await page.reload();
  const profile = page.getByRole("button", { name: /ada@example.test/ });
  await expect(profile).toBeVisible();
  await page.getByRole("radio", { name: "简体中文" }).check();
  await profile.click();
  await dialog.getByRole("button", { name: "退出桌面端登录" }).click();
  await page.reload();
  await expect(page.getByRole("button", { name: "登录", exact: true })).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(480);
});

test("an offline session can recover, explain temporary storage and sign out locally", async ({
  page,
}) => {
  await page.addInitScript(() => {
    let online = false;
    window.addEventListener("reconnect", () => {
      online = true;
    });
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        async invoke(command: string) {
          if (command === "new_chat") return null;
          if (command === "account_status") {
            return online
              ? {
                  state: "signedIn",
                  temporary: true,
                  user: { name: "Ada", email: "ada@example.test" },
                }
              : { state: "offline" };
          }
          if (command === "sign_out") throw "ACCOUNT_LOCAL_ONLY";
          throw new Error("Unexpected command");
        },
      },
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Kipivo account" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Couldn’t verify");
  await page.evaluate(() => window.dispatchEvent(new Event("reconnect")));
  await dialog.getByRole("button", { name: "Retry" }).click();
  await expect(dialog).toContainText("after quitting Kipivo");
  await dialog.getByRole("button", { name: "Done" }).click();
  await page.getByRole("button", { name: /ada@example.test/ }).click();
  await dialog.getByRole("button", { name: "Sign out of desktop" }).click();
  await expect(dialog.getByRole("alert")).toContainText("couldn’t revoke");
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeEnabled();
});

test("focus refreshes are throttled and a dismissed credential prompt waits for an explicit retry", async ({
  page,
}) => {
  await page.clock.install();
  await page.addInitScript(() => {
    let reads = 0;
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        async invoke(command: string) {
          if (command === "new_chat") return null;
          if (command !== "account_status") throw new Error("Unexpected command");
          document.body.dataset.reads = String(++reads);
          if (reads === 2) {
            await new Promise<void>((resolve) =>
              window.addEventListener("dismiss-prompt", () => resolve(), { once: true }),
            );
            throw "ACCOUNT_STORAGE";
          }
          return {
            state: "signedIn",
            temporary: false,
            user: { name: "Ada", email: "ada@example.test" },
          };
        },
      },
    });
  });
  await page.goto("/");
  const profile = page.getByRole("button", { name: /ada@example.test/ });
  const body = page.locator("body");
  const focus = () => page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(profile).toBeEnabled();
  await focus();
  await expect(body).toHaveAttribute("data-reads", "1");
  await page.clock.fastForward(31_000);
  await focus();
  await expect(body).toHaveAttribute("data-reads", "2");
  await page.clock.fastForward(31_000);
  await focus();
  await expect(body).toHaveAttribute("data-reads", "2");
  await page.evaluate(() => window.dispatchEvent(new Event("dismiss-prompt")));
  await expect(page.locator('dialog [role="alert"]')).toContainText("Unlock");
  await page.clock.fastForward(31_000);
  await focus();
  await expect(body).toHaveAttribute("data-reads", "2");
  await profile.click();
  await expect(body).toHaveAttribute("data-reads", "3");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.clock.fastForward(31_000);
  await focus();
  await expect(body).toHaveAttribute("data-reads", "4");
});

for (const offline of [true, false]) {
  test(`failed credential deletion preserves the ${offline ? "offline" : "signed-in"} account`, async ({
    page,
  }) => {
    await page.addInitScript((offline) => {
      let locked = true;
      Object.assign(window, {
        isTauri: true,
        __TAURI_INTERNALS__: {
          async invoke(command: string) {
            if (command === "new_chat") return null;
            if (command === "account_status") {
              return offline
                ? { state: "offline" }
                : {
                    state: "signedIn",
                    temporary: false,
                    user: { name: "Ada", email: "ada@example.test" },
                  };
            }
            if (command === "sign_out") {
              if (locked) {
                locked = false;
                throw "ACCOUNT_STORAGE";
              }
              return { state: "signedOut" };
            }
            throw new Error("Unexpected command");
          },
        },
      });
    }, offline);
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
    if (offline) await expect(dialog.getByRole("button", { name: "Retry" })).toBeEnabled();
    await page.keyboard.press("Escape");
    await expect(page.locator('dialog [role="alert"]')).toHaveCount(0);
    await profile.click();
    await signOut.click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeEnabled();
  });
}

test("a locked credential store permits temporary sign-in and late polls cannot undo cancellation", async ({
  page,
}) => {
  await page.addInitScript(() => {
    let waiting = false;
    let finishPoll: ((status: object) => void) | undefined;
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        async invoke(command: string) {
          if (command === "new_chat") return null;
          if (command === "account_status") {
            if (!waiting) throw "ACCOUNT_STORAGE";
            return new Promise((resolve) => {
              finishPoll = resolve;
              document.body.dataset.polling = "yes";
            });
          }
          if (command === "start_sign_in") {
            waiting = true;
            return {
              state: "pending",
              code: "ABCDEFGH",
              url: "https://example.test/device",
              retryMs: 1,
            };
          }
          if (command === "cancel_sign_in") {
            waiting = false;
            finishPoll?.({
              state: "signedIn",
              temporary: true,
              user: { name: "Ada", email: "ada@example.test" },
            });
            return { state: "signedOut" };
          }
          throw new Error("Unexpected command");
        },
      },
    });
  });
  await page.goto("/");
  const signIn = page.getByRole("button", { name: "Sign in", exact: true });
  await signIn.click();
  await expect(page.getByRole("alert")).toContainText("credential store");
  await page.getByRole("button", { name: "Continue sign-in" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-polling", "yes");
  await page.getByRole("button", { name: "Cancel sign-in" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(signIn).toBeEnabled();
  await expect(page.getByRole("button", { name: /ada@example.test/ })).toHaveCount(0);
});
