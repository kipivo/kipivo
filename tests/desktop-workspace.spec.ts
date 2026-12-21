import { expect, test, type Page } from "@playwright/test";
import { workspaceHost } from "./workspace-host.ts";

test.use({ locale: "en-US" });

function controls(page: Page) {
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const editor = page.getByRole("textbox", { name: "Message", exact: true });
  async function send(text: string) {
    await editor.fill(text);
    await editor.press("Enter");
  }
  async function open() {
    await workspaceHost(page);
    await expect(page.getByRole("button", { name: /^Choose model, Alpha/ })).toBeEnabled();
    await button("Choose folder").click();
    await expect(button("example")).toBeEnabled();
  }
  const log = page.getByRole("log");
  return { editor, send, button, open, log };
}

test("project history is opt in and restores completed context only after reconnecting the same folder", async ({
  page,
}) => {
  const { open, send, button, log } = controls(page);
  await page.setViewportSize({ width: 1320, height: 720 });
  await open();
  await send("First goal");
  await expect(log).toContainText("Reply 1");
  expect(await page.evaluate(() => sessionStorage.getItem("mockLibrary"))).toBeNull();
  await button("Settings").click();
  const store = page.getByRole("checkbox", { name: "Save history on this device" });
  await store.check();
  await expect(page.getByRole("dialog")).toContainText("Saved on this device");
  await page.keyboard.press("Escape");
  await button("Chat actions").click();
  await button("Pin").click();
  await expect(page.getByText("Pinned", { exact: true })).toBeVisible();
  await button("Chat actions").click();
  await button("Rename").click();
  await page.getByRole("textbox", { name: "Rename" }).fill("Release plan");
  await button("Save").click();
  await button("New chat").click();
  await expect(log).toHaveCount(0);
  await button("Chat actions").click();
  await button("Hide").click();
  await expect(button("Release plan")).toHaveCount(0);
  await button("Hidden chats").click();
  await button("Chat actions").click();
  await button("Show in projects").click();
  await button("Projects").click();
  await button("Search chats").click();
  await page.getByRole("textbox", { name: "Search chats" }).fill("Reply 1");
  await button("Release plan").click();
  await expect(log).toContainText("Reply 1");
  await expect
    .poll(() => page.evaluate(() => sessionStorage.mockLibrary?.includes("Release plan")))
    .toBe(true);
  await page.reload();
  await button("Release plan").click();
  await expect(log).toContainText("Reply 1");
  await send("Continue work");
  await expect(button("Send message")).toBeDisabled();
  await button("Select the original folder to continue this chat.").click();
  await button("Send message").click();
  await expect(log).toContainText("Restored correctly");
  await button("Settings").click();
  await store.click();
  await button("Turn off and delete").click();
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("mockLibrary"))).toBeNull();
});

test("tool steps group reads, flag failing checks, and keep workspace versions separate from the reply", async ({
  page,
}) => {
  const { open, send, button, log } = controls(page);
  await open();
  await send("Fail a check");
  await expect(log).toContainText("Reply 1");
  await log.locator("summary").first().click();
  await expect(log.getByText("Explore project · 2")).toBeVisible();
  await expect(log).not.toContainText("excluded-output");
  await expect(log).toContainText("Run check");
  await expect(log).toContainText("Failed");
  await button("Project details").click();
  const inspector = page.getByRole("dialog", { name: "Project details" });
  await expect(inspector).toContainText("canary");
  await expect(inspector).toContainText("Failed");
  await inspector.getByRole("button", { name: /src\/example\.ts/ }).click();
  const diff = page.getByRole("dialog", { name: "src/example.ts" });
  await expect(diff).toContainText("+after");
  await button("HEAD version").click();
  await expect(diff.locator("pre")).toHaveText("before\n");
  await button("Working file").click();
  await expect(diff.locator("pre")).toHaveText("after\n");
  await page.keyboard.press("Escape");
  await expect(inspector).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(button("Project details")).toBeFocused();
  await button("Activity").click();
  await page.getByRole("dialog").getByRole("button", { name: "Fail a check" }).click();
  await expect(log.getByRole("article").first()).toBeFocused();
});

test("queued turns run once, interruption takes priority and a manual stop pauses the queue", async ({
  page,
}) => {
  const { open, send, editor, button, log } = controls(page);
  await open();
  await send("Hold");
  await expect(button("Stop reply")).toBeEnabled();
  await send("Second");
  await expect(button("1 queued")).toBeVisible();
  const state = () => page.locator("html").getAttribute("data-runs");
  expect(await state()).toBe("alpha-readOnly");
  await page.evaluate(() => window.dispatchEvent(new Event("finish-reply")));
  await expect(log).toContainText("Reply 2");
  await send("Hold");
  await send("Later");
  await editor.fill("Important");
  await button("Interrupt and send next").click();
  await expect(log).toContainText("Reply 5");
  const texts = await log.locator("article").allTextContents();
  expect(texts.findIndex((s) => s.includes("Important"))).toBeLessThan(
    texts.findIndex((s) => s.includes("Later")),
  );
  await send("Hold");
  await send("Wait first");
  await button("Stop reply").click();
  await expect(button("Queue paused")).toBeVisible();
  expect((await state())?.split(",")).toHaveLength(6);
  await button("Queue paused").click();
  await button("Resume queue").click();
  await expect(log).toContainText("Reply 7");
  expect((await state())?.split(",")).toHaveLength(7);
});

test("a proposed edit requires a new preview after edits, cancellation or stale approval", async ({
  page,
}) => {
  const { open, send, button, log } = controls(page);
  await open();
  await button("Add context").click();
  await button("Request a patch").click();
  await send("Give me a patch");
  await log.getByRole("button", { name: /Review proposed edit/ }).click();
  const dialog = page.getByRole("dialog", { name: "Review proposed edit" });
  await expect(dialog.locator("pre")).toContainText("+after");
  await button("Edit patch").click();
  const edit = dialog.getByRole("textbox");
  await edit.fill((await edit.inputValue()).replace("+after", "+revised"));
  const apply = button("Apply once…");
  await expect(apply).toBeDisabled();
  await button("Refresh preview").click();
  await expect(dialog.locator("pre")).toContainText("+revised");
  await apply.click();
  await expect(dialog).toContainText("No changes were made");
  await apply.click();
  await expect(dialog).toContainText("no longer matches");
  await expect(apply).toBeDisabled();
  await button("Refresh preview").click();
  await apply.click();
  await expect(dialog).toBeHidden();
  await expect(log).toContainText("Edit applied");
  await expect(page.getByRole("button", { name: /File permissions/ })).toHaveText("Read-only");
});

test("keyboard commands, project notes, quoted replies, file references and drop work at minimum size", async ({
  page,
}) => {
  const { open, editor, button, log, send } = controls(page);
  await page.setViewportSize({ width: 480, height: 448 });
  await open();
  await page.keyboard.press("Control+k");
  const search = page.getByRole("combobox", { name: "Search and commands" });
  await expect(search).toBeFocused();
  await search.fill("project notes");
  await search.press("Enter");
  const notes = page.getByRole("textbox", { name: "Goal" });
  await notes.fill("shared goal");
  await page.keyboard.press("Escape");
  await send("First goal");
  await expect(log).toContainText("Reply 1");
  await log.getByRole("button", { name: "Quote in reply" }).last().click();
  await editor.fill("Check context @src/");
  const option = page.getByRole("option", { name: /src\/example\.ts/ });
  await expect(option).toBeVisible();
  await editor.press("Enter");
  await expect(button("Remove src/example.ts")).toBeVisible();
  const dataTransfer = await page.evaluateHandle(() => {
    const data = new DataTransfer();
    data.items.add(new File(["file-content"], "notes.txt", { type: "text/plain" }));
    return data;
  });
  await editor.dispatchEvent("drop", { dataTransfer });
  await expect(button("Remove notes.txt")).toBeVisible();
  await editor.press("Enter");
  await expect(log).toContainText("Context received");
  await page.keyboard.press("Meta+k");
  await search.fill("Reply 1");
  await search.press("Enter");
  await expect(log.getByRole("article").nth(1)).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(480);
  await page.keyboard.press("Control+k");
  await search.fill("Beta");
  await search.press("Enter");
  await expect(page.getByRole("button", { name: /Choose model, Beta/ })).toBeEnabled();
});

test("image paste blocks unsupported models and only forwards image bytes to a capable Pi session", async ({
  page,
}) => {
  const { open, button, editor, log } = controls(page);
  await open();
  await button("Settings").click();
  await page.getByRole("checkbox", { name: "Save history on this device" }).check();
  await page.keyboard.press("Escape");
  await editor.fill("Look at the image");
  await editor.evaluate(async (input) => {
    const canvas = document.createElement("canvas");
    canvas.width = 8;
    canvas.height = 8;
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/png"));
    const transfer = new DataTransfer();
    transfer.items.add(new File([blob!], "pasted.png", { type: "image/png" }));
    input.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }),
    );
  });
  await expect(button("Remove pasted.png")).toBeVisible();
  await expect(button("Send message")).toBeDisabled();
  await expect(page.getByRole("alert")).toContainText("image-capable");
  await editor.fill("Look at the image @vision");
  await expect(page.getByRole("option", { name: /vision-one/ })).toBeVisible();
  await editor.press("Enter");
  await expect(button("Send message")).toBeEnabled();
  await button("Send message").click();
  await expect(log).toContainText("Image received");
  await expect
    .poll(() => page.evaluate(() => sessionStorage.mockLibrary?.includes("Image received")))
    .toBe(true);
  expect(
    await page.evaluate(() => /image\/jpeg|data:image|base64/.test(sessionStorage.mockLibrary)),
  ).toBe(false);
});

for (const writable of [false, true]) {
  test(
    "an ordered team hands off from " +
      (writable ? "workspace write" : "read-only") +
      " to read-only review and verification",
    async ({ page }) => {
      const { open, button, log } = controls(page);
      await open();
      const permissions = page.getByRole("button", { name: /File permissions/ });
      if (writable) {
        await permissions.click();
        await page.getByRole("menuitemradio", { name: /^Workspace write/ }).click();
        await expect(permissions).toHaveText("Workspace write");
      }
      await button("Activity").click();
      await button("New task").click();
      const form = page.getByRole("dialog", { name: "New task" });
      await form.getByRole("combobox", { name: "Workflow" }).selectOption("team");
      await form.getByRole("textbox", { name: "Goal" }).fill("Build an action");
      await form.getByRole("textbox", { name: "Acceptance criteria" }).fill("a blue button");
      await form.getByRole("combobox", { name: "Review", exact: true }).selectOption({ index: 1 });
      await form.getByRole("combobox", { name: "Verify", exact: true }).selectOption({ index: 2 });
      await button("Add to queue").click();
      await expect(form).toHaveCount(0);
      await expect(page.locator("html")).toHaveAttribute(
        "data-runs",
        (writable ? "alpha-workspaceWrite" : "alpha-readOnly") + ",beta-readOnly,gamma-readOnly",
      );
      const inspector = page.getByRole("dialog", { name: "Project details" });
      await expect(inspector.getByText("Awaiting acceptance")).toHaveCount(3);
      await inspector.getByRole("button", { name: "Accept result" }).first().click();
      await expect(inspector.getByText("Awaiting acceptance")).toHaveCount(2);
      await page.keyboard.press("Escape");
      await expect(page.getByRole("button", { name: /^Choose model, Alpha/ })).toBeEnabled();
      await expect(permissions).toHaveText("Read-only");
      for (const role of ["Implement", "Review", "Verify"])
        await expect(log.locator("summary").filter({ hasText: role })).toHaveCount(1);
      for (const role of ["Implementation", "Review", "Verification"])
        await expect(log).toContainText(role + " handed off");
    },
  );
}

test("event and clock workflows wait for their trigger and a reload cannot replay them", async ({
  page,
}) => {
  await page.clock.install({ time: new Date(2026, 0, 12, 9, 30, 0) });
  const { open, button, send, log } = controls(page);
  await open();
  await button("Settings").click();
  await page.getByRole("checkbox", { name: "Save history on this device" }).check();
  await page.keyboard.press("Escape");
  async function schedule(clock: boolean) {
    await button("Activity").click();
    await button("New task").click();
    const form = page.getByRole("dialog", { name: "New task" });
    await form.getByRole("combobox", { name: "Workflow" }).selectOption("summary");
    if (clock) {
      await form.getByRole("checkbox", { name: "Schedule once" }).check();
      await form.getByLabel("Start time").fill("2026-01-12T09:32");
    } else
      await form.getByRole("checkbox", { name: "After the next successful chat reply" }).check();
    await button("Add to queue").click();
    await expect(form).toBeHidden();
    await page.keyboard.press("Escape");
  }
  await schedule(false);
  await expect(button("1 queued")).toBeVisible();
  await expect(page.locator("html")).not.toHaveAttribute("data-runs", /.+/);
  await send("Normal chat");
  await expect(log).toContainText("Reply 2");
  await schedule(true);
  await page.clock.fastForward(30_000);
  await expect(log).not.toContainText("Reply 3");
  await page.clock.fastForward(95_000);
  await expect(log).toContainText("Reply 3");
  await schedule(false);
  await expect
    .poll(() =>
      page.evaluate(() => JSON.parse(sessionStorage.mockLibrary).threads[0].tasks.at(-1).status),
    )
    .toBe("queued");
  await page.reload();
  await button("Toggle projects").click();
  await button("Normal chat").click();
  await button("Select the original folder to continue this chat.").click();
  await send("Next chat");
  await expect(log).toContainText("Next chat");
  await button("Activity").click();
  await expect(page.getByText("On hold", { exact: true })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-runs", "alpha-readOnly");
});

test("a mismatched project stays disconnected from saved messages and project memory", async ({
  page,
}) => {
  const { open, send, button, log } = controls(page);
  await open();
  await button("Settings").click();
  await page.getByRole("checkbox", { name: "Save history on this device" }).check();
  await page.keyboard.press("Escape");
  await send("First goal");
  await expect
    .poll(() => page.evaluate(() => sessionStorage.mockLibrary?.includes("Reply 1")))
    .toBe(true);
  await page.reload();
  await button("Toggle projects").click();
  await button("First goal").click();
  await page.evaluate(() => {
    document.documentElement.dataset.other = "true";
  });
  await button("Select the original folder to continue this chat.").click();
  await expect(button("different")).toBeVisible();
  await expect(log).toHaveCount(0);
  await expect(page.getByText(/different project/)).toBeVisible();
  await send("Continue work");
  await expect(log).toContainText("Reply 1");
  await expect(log).not.toContainText("Restored correctly");
});

test("switching project while a timer is pending disarms the scheduled task", async ({ page }) => {
  const { open, button } = controls(page);
  await page.clock.install({ time: new Date(2026, 0, 12, 9, 30, 0) });
  await open();
  await button("Activity").click();
  await button("New task").click();
  const form = page.getByRole("dialog", { name: "New task" });
  await form.getByRole("combobox", { name: "Workflow" }).selectOption("checklist");
  await form.getByRole("checkbox", { name: "Schedule once" }).check();
  await form.getByLabel("Start time").fill("2026-01-12T09:32");
  await button("Add to queue").click();
  await page.keyboard.press("Escape");
  await button("Remove folder and start a new chat").click();
  await expect(button("Choose folder")).toBeEnabled();
  await page.clock.fastForward(180_000);
  await expect(page.locator("html")).not.toHaveAttribute("data-runs", /.+/);
});

test("the palette finds projects and the activity panel links to unresolved results in other chats", async ({
  page,
}) => {
  const { open, send, button, log } = controls(page);
  await open();
  await send("Fail a check");
  await expect(log).toContainText("Reply 1");
  await button("Remove folder and start a new chat").click();
  await expect(button("Choose folder")).toBeEnabled();
  await page.keyboard.press("Meta+k");
  const search = page.getByRole("combobox", { name: "Search and commands" });
  await search.fill("example");
  await expect(page.getByRole("option", { name: /Start a chat in this project/ })).toBeVisible();
  await expect(page.getByRole("option", { name: /Fail a check/ })).toBeVisible();
  await search.press("Enter");
  await expect(button("example")).toBeVisible();
  await expect(log).toHaveCount(0);
  await button("Needs attention · 1").click();
  const inspector = page.getByRole("dialog", { name: "Project details" });
  await inspector.getByRole("button", { name: /Fail a check/ }).click();
  await inspector.getByRole("button", { name: "Mark as seen" }).click();
  await expect(inspector).toContainText("Nothing needs attention");
  await page.keyboard.press("Escape");
  await expect(log).toContainText("Reply 1");
  await expect(button("Needs attention · 1")).toHaveCount(0);
});

test("a rejected attachment keeps the draft and blocks sending until dismissed", async ({
  page,
}) => {
  const { open, button, editor, log } = controls(page);
  await open();
  await editor.fill("Check the attached note");
  const drop = await page.evaluateHandle(() => {
    const data = new DataTransfer();
    data.items.add(new File(["fixture"], ".env", { type: "text/plain" }));
    return data;
  });
  await editor.dispatchEvent("drop", { dataTransfer: drop });
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(button("Send message")).toBeDisabled();
  await editor.press("Enter");
  await expect(log).toHaveCount(0);
  await page.getByRole("alert").getByRole("button", { name: "Close" }).click();
  await expect(editor).toHaveValue("Check the attached note");
  await button("Send message").click();
  await expect(log).toContainText("Reply 1");
});

test("a task editor keeps its draft and keyboard focus when resizing between a sidebar and drawer", async ({
  page,
}) => {
  const { open, button } = controls(page);
  await page.setViewportSize({ width: 1320, height: 720 });
  await open();
  await button("Activity").click();
  await button("New task").click();
  const form = page.getByRole("dialog", { name: "New task" });
  const goal = form.getByRole("textbox", { name: "Goal" });
  await goal.fill("Keep this draft");
  await page.setViewportSize({ width: 480, height: 480 });
  await expect(goal).toHaveValue("Keep this draft");
  await expect(goal).toBeFocused();
  await button("Add to queue").click();
  const drawer = page.getByRole("dialog", { name: "Project details" });
  await expect(drawer).toBeVisible();
  await expect(drawer).toContainText("Keep this draft");
  await button("New task").click();
  await goal.fill("Keep this too");
  await page.setViewportSize({ width: 1320, height: 720 });
  await expect(goal).toHaveValue("Keep this too");
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  await expect(page.getByRole("complementary", { name: "Project details" })).toBeVisible();
});
