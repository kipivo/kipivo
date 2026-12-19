import { expect, test } from "@playwright/test";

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
          if (command === "stop_reply") return cancel?.();
          if (command !== "send_message") throw new Error("Unexpected native command");
          args.events.onmessage({ type: "working" });
          if (args.prompt === "follow up") {
            await new Promise<void>((_, reject) => {
              cancel = () => reject("Stopped.");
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
  await page.getByRole("button", { name: "Edit prompt" }).click();
  await expect(text).toHaveValue("follow up");
  await page.getByRole("button", { name: "New chat", exact: true }).click();
  await expect(stream).toHaveCount(0);
  await expect(page.getByRole("button", { name: "example" })).toBeVisible();
  await page.getByRole("button", { name: /Remove folder/ }).click();
  await expect(page.getByRole("button", { name: "Choose folder" })).toBeVisible();
});
