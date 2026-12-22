import { expect, test, type Page } from "@playwright/test";
import { setPreference } from "./desktop-preferences.js";

test.use({ locale: "en-US" });

async function host(page: Page) {
  await page.addInitScript(() => {
    type Channel = { onmessage: (value: object) => void };
    let channel: Channel | undefined;
    let close: (reason: string) => void;
    let provider: object | undefined;
    let access = "readOnly";
    let count = 0;
    let replies = 0;
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        transformCallback: () => ++count,
        async invoke(
          command: string,
          args: {
            action: {
              type: string;
              name: string;
              model: string;
              baseUrl: string;
              contextWindow: number;
              apiKey: string | null;
            };
            events: Channel;
            launch: { kind: string; access: string; prompt: string };
            access: string;
            line: string;
          },
        ) {
          if (command === "new_chat") return null;
          if (command === "choose_folder") return "project";
          if (command === "request_chat_access") {
            access = args.access;
            return true;
          }
          if (command === "background_tasks") return JSON.stringify({ type: "offline" });
          if (command === "provider_settings") {
            const { type, name, model, baseUrl, contextWindow, apiKey } = args.action;
            if (type === "save") {
              if (!apiKey || !model) throw "PROCESS_FAILED";
              provider = { id: "test", name, model, baseUrl, contextWindow, hasKey: true };
            } else if (type === "remove") provider = undefined;
            return provider ? [provider] : [];
          }
          if (command === "start_agent") {
            if (channel || args.launch.access !== access) throw "PROCESS_FAILED";
            if (args.launch.kind === "codex") {
              const emit = (record: object) =>
                args.events.onmessage({ type: "stdout", line: JSON.stringify(record) });
              const prompt = args.launch.prompt;
              if (
                !prompt.includes("First turn") ||
                !prompt.includes("First answer") ||
                !prompt.endsWith("Check")
              )
                throw "PROCESS_FAILED";
              emit({ type: "thread.started", thread_id: "bb-22" });
              emit({
                type: "item.completed",
                item: { type: "agent_message", text: "Context received" },
              });
              emit({ type: "turn.completed" });
              return 3;
            }
            if (args.launch.kind !== "kipivo") throw "PROCESS_FAILED";
            channel = args.events;
            channel.onmessage({ type: "ready", cwd: "/project" });
            return new Promise((_, reject) => {
              close = reject;
            });
          }
          if (command === "stop_reply" && channel) {
            channel = undefined;
            close("STOPPED");
            return true;
          }
          if (command === "write_agent" && channel) {
            const { id, type, provider } = JSON.parse(args.line);
            const emit = (record: object) =>
              channel?.onmessage({ type: "stdout", line: JSON.stringify({ id, ...record }) });
            if (type === "prompt" && provider === "test") {
              if (access === "fullAccess") {
                for (const [sequence, kind] of [
                  [1, "search"],
                  [2, "browser"],
                ])
                  emit({
                    type: "step",
                    sequence,
                    kind,
                    status: "succeeded",
                    text: "excluded-output",
                  });
              }
              emit({ type: "message", text: ++replies === 1 ? "First " : "Second " });
              emit({ type: "delta", text: "answer" });
            } else if (type === "compact") emit({ type: "compacting" });
            else throw "PROCESS_FAILED";
            emit({
              type: "usage",
              used: type === "compact" ? 500 : 2000,
              window: 10000,
              estimated: type === "compact",
              canCompact: type !== "compact",
              compactions: type === "compact" ? 1 : 0,
            });
            emit({ type: "done" });
            return;
          }
          throw "PROCESS_UNAVAILABLE";
        },
      },
    });
  });
}

test("configure a provider, compact in place, and switch sources with the original exchange", async ({
  page,
}) => {
  await host(page);
  await page.goto("/");
  const settings = page.getByRole("button", { name: "Model providers", exact: true });
  await page.getByRole("button", { name: /Choose model,/ }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Manage model sources" }).click();
  await dialog.getByRole("button", { name: "Model providers", exact: true }).press("Enter");
  await dialog.getByRole("button", { name: /DeepSeek/ }).click();
  await expect(dialog.getByLabel("API base URL")).toHaveValue("https://api.deepseek.com");
  const key = dialog.getByLabel("API key", { exact: true });
  await expect(key).toHaveAttribute("type", "password");
  await key.fill("example-only");
  await key.press("Enter");
  await expect(dialog).toBeHidden();
  const model = page.getByRole("button", { name: /Choose model,/ });
  await expect(model).toContainText("deepseek-flash");
  const editor = page.getByRole("textbox", { name: "Message" });
  await editor.fill("First turn");
  await editor.press("Enter");
  const log = page.getByRole("log");
  await expect(log).toContainText("First answer");
  await editor.fill("Check");
  await page.setViewportSize({ width: 320, height: 620 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.getByRole("button", { name: "Context usage 20%" }).click();
  await dialog.getByRole("button", { name: "Compact", exact: true }).click();
  await expect(page.getByRole("button", { name: "Context usage 5%" })).toBeVisible();
  await page.setViewportSize({ width: 920, height: 620 });
  await page.getByRole("button", { name: "Project details" }).click();
  await expect(page.getByRole("dialog", { name: "Project details" })).toContainText("500 / 10,000");
  await page.keyboard.press("Escape");
  await expect(editor).toHaveValue("Check");
  await expect(log.getByRole("article")).toHaveCount(2);
  await model.click();
  await dialog.getByRole("textbox").fill("Default model");
  await dialog.getByRole("textbox").press("Enter");
  await expect(model).toContainText("Default model");
  await expect(page.getByRole("button", { name: /Context usage/ })).toHaveCount(0);
  await editor.press("Enter");
  await expect(log).toContainText("Context received");
  await settings.click();
  await dialog.getByRole("button", { name: /DeepSeek/ }).click();
  await expect(key).toHaveValue("");
  await dialog.getByRole("button", { name: "Remove provider" }).click();
  await dialog.getByRole("button", { name: "Remove provider" }).click();
  await expect(dialog).toBeHidden();
  await expect(log).toContainText("First answer");
  expect(await page.evaluate(() => JSON.stringify(localStorage).includes("example-only"))).toBe(
    false,
  );
});

test("full access describes the isolated browser and the timeline shows only tool progress", async ({
  page,
}) => {
  await host(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Model providers", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: /DeepSeek/ }).click();
  const key = dialog.getByLabel("API key", { exact: true });
  await key.fill("example-only");
  await key.press("Enter");
  await expect(dialog).toBeHidden();
  await page.getByRole("button", { name: "Choose folder" }).click();
  const permissions = page.getByRole("button", { name: /File permissions/ });
  await permissions.click();
  await page.getByRole("menuitemradio", { name: /^Full access/ }).click();
  await expect(page.getByText(/use an isolated browser/)).toBeVisible();
  const editor = page.getByRole("textbox", { name: "Message" });
  await editor.fill("Check the project and page");
  await editor.press("Enter");
  const log = page.getByRole("log");
  await expect(log).toContainText("First answer");
  await page.setViewportSize({ width: 390, height: 620 });
  await log.locator("summary").first().press("Enter");
  await expect(log.getByText("Search", { exact: true })).toBeVisible();
  await expect(log.getByText("Use browser", { exact: true })).toBeVisible();
  await expect(log).not.toContainText("excluded-output");
  await permissions.click();
  await page.getByRole("menuitemradio", { name: /^Read-only/ }).click();
  await expect(permissions).toHaveText("Read-only");
  await expect(page.getByText(/use an isolated browser/)).toHaveCount(0);
});

test("provider settings fit a narrow window, localize, and handle setup failures", async ({
  page,
}) => {
  await host(page);
  await page.setViewportSize({ width: 390, height: 620 });
  await page.goto("/");
  await setPreference(page, "简体中文");
  const settings = page.getByRole("button", { name: "模型服务商", exact: true });
  await settings.focus();
  await settings.press("Enter");
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: /DeepSeek/ }).click();
  await dialog.getByRole("button", { name: "保存并使用" }).click();
  await expect(dialog.getByRole("alert")).toContainText("密钥");
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(settings).toBeFocused();
});
