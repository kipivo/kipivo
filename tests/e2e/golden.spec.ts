import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

const fixture = process.env.KIPIVO_E2E_DIRECTORY!;
const gate = join(fixture, "release-check");

async function login(page: Page) {
  await page.goto("/");
  await page.getByLabel("Development username").fill("golden");
  await page.getByRole("button", { name: "Dev Login" }).click();
  await expect(page.getByRole("heading", { name: "Workspaces" })).toBeVisible();
  await page.getByRole("link", { name: "Personal" }).click();
}

async function dispatch(page: Page, prompt: string) {
  await page.getByRole("link", { name: "golden-repo main" }).click();
  await expect(page.getByRole("heading", { name: "golden-repo", exact: true })).toBeVisible();
  await page.getByLabel("Task prompt").fill(prompt);
  await page.getByRole("button", { name: "Dispatch task" }).click();
  await expect(page.getByRole("heading", { name: prompt })).toBeVisible();
}

async function awaitReview(page: Page) {
  await expect(
    page.getByRole("status").getByText("Awaiting review", { exact: true }),
  ).toBeVisible();
}

test("dev login shows an online runner and its bound project", async ({ page }) => {
  await login(page);
  const commands = page.getByRole("button", { name: "Commands" });
  await commands.focus();
  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: "Commands" });
  await expect(palette.getByRole("combobox")).toBeFocused();
  await expect(palette.getByRole("option", { name: "golden-repo" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(palette).toBeHidden();
  await expect(commands).toBeFocused();
  await page.getByRole("link", { name: "Runners" }).click();
  const runner = page
    .getByRole("listitem")
    .filter({ has: page.getByRole("heading", { name: "Golden runner" }) });
  await expect(runner.getByText("Online", { exact: true })).toBeVisible();
  await expect(runner.locator("time")).toBeVisible();
  await expect(runner.getByRole("link", { name: "golden-repo", exact: true })).toBeVisible();

  await page.goto("/workspaces/not-a-uuid/runners");
  await expect(page.getByText("Page not found.", { exact: true })).toBeVisible();
  await expect(page.getByRole("main")).toHaveCount(1);
  await page.goto("/desktop-sign-in?code_challenge=invalid&state=invalid");
  await expect(page.getByText("Start a new sign-in from the Kipivo desktop app.")).toBeVisible();
  const pkceValue = "1".repeat(43);
  await page.goto(`/desktop-sign-in?code_challenge=${pkceValue}&state=${pkceValue}`);
  const authorize = page.locator('form[action="/api/desktop/authorize"]');
  await expect(authorize.getByRole("button", { name: "Open Kipivo Desktop" })).toBeVisible();
  await expect(authorize.locator('input[name="state"]')).toHaveValue(pkceValue);
  await expect(page.getByRole("main")).toHaveCount(1);
});

test("dispatch streams timeline events before reaching review", async ({ page }) => {
  await rm(gate, { force: true });
  try {
    await login(page);
    const stream = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/sse" && response.url().includes("run%3A"),
    );
    await dispatch(page, "Write a result from the live timeline test");
    expect((await stream).ok()).toBe(true);
    await expect(page.getByText("Agent message", { exact: true }).first()).toBeVisible();
    await expect(page.getByText("Tool started", { exact: true })).toBeVisible();
    await expect(page.getByText("File changed", { exact: true })).toBeVisible();
    await expect(page.getByText("Check started", { exact: false })).toBeVisible();
    await expect(page.getByRole("status").getByText("Running", { exact: true })).toBeVisible();
    await expect(page.getByText("Check completed", { exact: false })).toHaveCount(0);
    await writeFile(gate, "release");
    await expect(page.getByText("Check completed", { exact: false })).toBeVisible();
    await awaitReview(page);
  } finally {
    await writeFile(gate, "release");
  }
});

test("reviews a diff, sends feedback, and squash merges the second run", async ({
  page,
}, testInfo) => {
  await writeFile(gate, "release");
  await login(page);
  const prompt = `Write the initial golden review result ${testInfo.repeatEachIndex + 1}`;
  const feedback = `Record the reviewer's feedback ${testInfo.repeatEachIndex + 1}`;
  await dispatch(page, prompt);
  await awaitReview(page);
  await expect(page.getByRole("heading", { name: "Unified diff" })).toBeVisible();
  await expect(page.getByText("kipivo-result.txt", { exact: false }).first()).toBeVisible();
  const changedFiles = page.getByRole("navigation", { name: "Changed files" });
  const resultFile = changedFiles.getByRole("button", { name: /kipivo-result.txt/ });
  await expect(resultFile).toHaveAttribute("aria-current", "true");
  await expect(resultFile).toContainText("+1");
  await expect(page.getByRole("heading", { name: "Automated checks" })).toBeVisible();
  await expect(page.getByText("Passed", { exact: true })).toBeVisible();
  const sendBack = page.getByRole("button", { name: "Send back" });
  await sendBack.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(sendBack).toBeFocused();
  await sendBack.click();
  await dialog.getByLabel("Feedback for the next run").fill(feedback);
  await dialog.getByRole("button", { name: "Send back" }).click();
  await expect(page.getByRole("combobox", { name: "Run history" }).locator("option")).toHaveText([
    "Latest run",
    "Run 1",
    "Run 2",
  ]);
  await awaitReview(page);
  await expect(page.getByText("kipivo-feedback.txt", { exact: false }).first()).toBeVisible();
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: join(fixture, "repo"), encoding: "utf8" }).trim();
  const parent = git("rev-parse", "main");
  await page.getByRole("button", { name: "Approve and merge" }).click();
  await expect(page.getByRole("status").getByText("Merged", { exact: true })).toBeVisible();
  expect(git("show", "-s", "--format=%P", "main")).toBe(parent);
  expect(git("show", "main:kipivo-result.txt")).toBe(prompt);
  expect(git("show", "main:kipivo-feedback.txt")).toBe(feedback);

  const history = page.getByRole("combobox", { name: "Run history" });
  await history.selectOption({ label: "Run 1" });
  await expect(page).toHaveURL(/\/runs\/[\da-f-]{36}$/);
  await page.reload();
  await expect(history.locator("option:checked")).toHaveText("Run 1");
  await history.selectOption({ label: "Latest run" });
  await expect(page.getByRole("status").getByText("Merged", { exact: true })).toBeVisible();
});
