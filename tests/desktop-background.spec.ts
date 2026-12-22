import { expect, test, type Page } from "@playwright/test";
import { workspaceHost } from "./workspace-host.js";

test.use({ locale: "en-US" });

type Request = {
  owner: string;
  action: {
    type: string;
    id: string;
    goal: string;
    title: string;
    project: string;
    provider: string;
    dueAt: number | null;
    attempt: number;
  };
};

async function tasks(page: Page) {
  const provider = "4a8d9559-71be-4c68-9141-53e0150ed7e6";
  let online = false;
  let version = 0;
  let entry: Request["action"] | undefined;
  let attempt = 1;
  let status = "queued";
  const calls: Request[] = [];
  // The mock outlives the page, just as a native worker outlives its WebView.
  await page.exposeFunction("taskHost", ({ owner, action }: Request) => {
    calls.push({ owner, action });
    const task = entry && {
      title: entry.title,
      id: entry.id,
      project: "example",
      model: "Local",
      createdAt: 100,
      updatedAt: 200,
      dueAt: entry.dueAt,
      status,
      attempt,
      error: null,
      activity: null,
    };
    switch (action.type) {
      case "sync":
        return JSON.stringify(
          online
            ? { type: "snapshot", cursor: provider + ":" + ++version, tasks: task ? [task] : [] }
            : { type: "offline" },
        );
      case "submit":
        online = true;
        entry = action;
        status = action.dueAt ? "queued" : "running";
        break;
      case "start":
        online = true;
        break;
      case "stop":
        online = false;
        break;
      case "cancel":
        status = "canceled";
        break;
      case "remove":
        entry = undefined;
        break;
      case "retry":
        attempt++;
        status = "completed";
        break;
      case "get":
        return JSON.stringify({
          type: "detail",
          task,
          goal: entry?.goal,
          answer: status === "completed" ? "**Synthetic** result" : null,
        });
      default:
        throw new Error("Unexpected task action");
    }
    return JSON.stringify({ type: "ok" });
  });
  await workspaceHost(page);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const group = page.getByRole("region", { name: "Background tasks", exact: true });
  const row = group.getByRole("button", { name: /Verify project/ });
  const detail = page.getByRole("dialog", { name: "Task details" });
  await expect(button("Choose folder")).toBeEnabled();
  await button("Choose folder").click();
  await expect(button("example")).toBeEnabled();
  await button("Activity").press("Enter");
  await expect(group).toContainText("Stopped");
  await button("New background task").press("Enter");
  const form = page.getByRole("dialog", { name: "New background task" });
  await expect(form.getByLabel("Task name")).toBeFocused();
  await form.getByLabel("Task name").fill("Verify project");
  await form.getByLabel("Goal").fill("Review the fixture");
  return {
    button,
    group,
    row,
    detail,
    form,
    calls,
    interrupt: () => {
      status = "interrupted";
    },
  };
}

test("background work survives a reload and interrupted work waits for a manual retry", async ({
  page,
}) => {
  const { button, group, form, row, detail, calls, interrupt } = await tasks(page);
  await form.getByRole("button", { name: "Run in background" }).press("Enter");
  await expect(row).toContainText("Running");
  await expect(page.getByRole("heading", { name: "Chat tasks" })).toBeVisible();
  await expect(page.getByText(/No tasks yet/)).toHaveCount(0);
  const submitted = calls.filter((c) => c.action.type === "submit");
  expect(submitted).toHaveLength(1);
  expect(submitted[0]).toEqual({
    owner: "guest",
    action: {
      type: "submit",
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      project: "example-id",
      title: "Verify project",
      goal: "Review the fixture",
      provider: "4a8d9559-71be-4c68-9141-53e0150ed7e6",
      dueAt: null,
    },
  });
  await expect(group).not.toContainText("Review the fixture");
  interrupt();
  await page.reload();
  await button("Activity").press("Enter");
  await expect(row).toContainText("Interrupted");
  await expect(page.getByRole("heading", { name: "Needs attention" })).toHaveCount(0);
  await row.press("Enter");
  await expect(detail).toContainText("Review the fixture");
  await expect(detail).toContainText("Retrying sends it again");
  expect(calls.some((c) => c.action.type === "retry")).toBe(false);
  await button("Run again").press("Enter");
  await expect(detail).toHaveCount(0);
  await group.getByText(/Completed and canceled/).click();
  await row.press("Enter");
  await expect(detail).toContainText("Attempt 2");
  await expect(detail.locator("strong")).toHaveText("Synthetic");
  await expect(detail).toContainText("Synthetic result");
  await expect(detail.getByRole("button", { name: "Copy response" })).toBeVisible();
  await button("Delete task").press("Enter");
  await expect(detail).toContainText("Delete this task");
  await button("Delete task").press("Enter");
  await expect(row).toHaveCount(0);
  expect(calls.filter((c) => c.action.type === "remove").map((c) => c.action.attempt)).toEqual([2]);
  await button("Stop service").click();
  const confirmation = page.getByRole("dialog", { name: "Stop the background service?" });
  await confirmation.getByRole("button", { name: "Stop service" }).press("Enter");
  await expect(group).toContainText("Stopped");
  await button("Start service").click();
  await expect(group).toContainText("Running");
});

test("narrow scheduled task dialog rejects past dates and allows canceling the queued task", async ({
  page,
}) => {
  await page.setViewportSize({ width: 420, height: 560 });
  const { form, row, button, calls, detail, group } = await tasks(page);
  await form.getByLabel("Start time").fill("2020-01-01T12:00");
  await button("Schedule task").click();
  await expect(form.getByRole("alert")).toContainText("Choose a future time");
  await form.getByLabel("Start time").fill("2099-02-04T12:00");
  expect(await form.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await button("Schedule task").click();
  await expect(form).toHaveCount(0);
  await expect(row).toContainText("2099");
  await row.press("Enter");
  await expect(detail).toContainText("Scheduled");
  await button("Cancel task").press("Enter");
  await expect(group.getByText(/Completed and canceled/)).toBeVisible();
  expect(calls.filter((c) => c.action.type === "cancel").map((c) => c.action.attempt)).toEqual([1]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(420);
});
