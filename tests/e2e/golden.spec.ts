import { expect, test, type Locator, type Page, type Request } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

const fixture = process.env.KIPIVO_E2E_DIRECTORY!;
const gate = join(fixture, "release-check");

async function chooseOption(page: Page, select: Locator, name: string) {
  await select.click();
  await page.getByRole("option", { name, exact: true }).click();
}

async function login(page: Page, projectsHeading = "Projects") {
  await page.goto("/sign-in");
  const zh = projectsHeading === "项目";
  await page.getByLabel(zh ? "开发登录用户名" : "Development username").fill("golden");
  await page.getByRole("button", { name: zh ? "开发登录" : "Dev Login" }).click();
  await expect(page).toHaveURL(/\/console\/workspaces\/[\da-f-]{36}$/);
  await expect(page.getByRole("heading", { name: projectsHeading, exact: true })).toBeVisible();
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

for (const client of ["desktop", "mobile"]) {
  test(`${client} sign-in handles missing and invalid PKCE parameters`, async ({ page }) => {
    const errors: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    const nonce = "a".repeat(43);
    const invalidSearches = [
      "",
      `?state=${nonce}`,
      `?code_challenge=${nonce}`,
      `?code_challenge=invalid&state=${nonce}`,
      `?code_challenge=${nonce}&state=invalid`,
      "?code_challenge=invalid&state=invalid",
    ];
    for (const search of invalidSearches) {
      const response = await page.goto(`/${client}-sign-in${search}`);
      expect(response?.status()).toBe(200);
      await expect(
        page.getByText(`Start a new sign-in from the Kipivo ${client} app.`),
      ).toBeVisible();
    }
    expect(errors).toEqual([]);
  });
}

test("signed-in visitors can browse home while /console redirects to the default workspace", async ({
  baseURL,
  browser,
  context,
  page,
}) => {
  const login = await context.request.post("/api/auth/dev-login", {
    headers: { Origin: baseURL! },
    data: { username: "golden" },
  });
  expect(login.ok()).toBe(true);

  const noScripts = await browser.newContext({
    baseURL,
    storageState: await context.storageState(),
    javaScriptEnabled: false,
  });
  try {
    const homePage = await noScripts.newPage();
    await homePage.goto("/");
    await expect(homePage).toHaveURL(/\/$/);
    await expect(
      homePage.getByRole("heading", { name: "Signed in and ready to resume" }),
    ).toBeVisible();
    await expect(homePage.getByRole("button", { name: "Dev Login" })).toBeHidden();

    const consolePage = await noScripts.newPage();
    await consolePage.goto("/console");
    await expect(consolePage).toHaveURL(/\/console\/workspaces\/[\da-f-]{36}$/);
  } finally {
    await noScripts.close();
  }

  const renderErrors: string[] = [];
  page.on("pageerror", (error) => renderErrors.push(error.message));
  await page.goto("/");
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", { name: "Signed in and ready to resume" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Dev Login" })).toBeHidden();

  const browserQuery = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/rpc/workspaces/list",
    { timeout: 10_000 },
  );
  await page.locator("header").getByRole("link", { name: "Open console" }).click();
  expect((await browserQuery).ok()).toBe(true);
  await expect(page).toHaveURL(/\/console\/workspaces\/[\da-f-]{36}$/);
  await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
  const signOut = page.waitForResponse((response) => response.url().endsWith("/api/auth/sign-out"));
  await page.getByRole("button", { name: "Account", exact: true }).click();
  await page.getByRole("menuitem", { name: "Sign out", exact: true }).click();
  expect((await signOut).ok()).toBe(true);
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("button", { name: "Dev Login" })).toHaveCount(0);
  await page.locator("header").getByRole("link", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/sign-in$/);
  await expect(page.getByRole("button", { name: "Dev Login" })).toBeVisible();
  expect(renderErrors).toEqual([]);
});

test("opens the default workspace cleanly across console hydration", async ({
  context,
  baseURL,
  page,
}) => {
  const login = await context.request.post("/api/auth/dev-login", {
    headers: { Origin: baseURL! },
    data: { username: "golden" },
  });
  expect(login.ok()).toBe(true);

  const scripts = Promise.withResolvers<void>();
  await page.route("**/*", async (route) => {
    if (route.request().resourceType() === "script") await scripts.promise;
    await route.continue();
  });
  try {
    await page.goto("/console", { waitUntil: "commit" });
    await expect(page).toHaveURL(/\/console\/workspaces\/[\da-f-]{36}$/);

    const browserQuery = page.waitForResponse(
      (response) => new URL(response.url()).pathname === "/rpc/workspaces/list",
    );
    scripts.resolve();
    expect((await browserQuery).ok()).toBe(true);
    await expect(page.getByRole("link", { name: "golden-repo main" })).toBeVisible();
  } finally {
    scripts.resolve();
  }
});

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
  await expect(runner.getByText("Executors", { exact: true })).toBeVisible();
  await expect(runner.getByText("mock", { exact: true })).toBeVisible();
  await expect(runner.getByRole("link", { name: "golden-repo", exact: true })).toBeVisible();

  let sessionRequests = 0;
  const trackSession = (request: Request) => {
    if (new URL(request.url()).pathname === "/api/auth/get-session") sessionRequests++;
  };
  page.on("request", trackSession);
  await page.goto("/sign-in");
  await expect(page).toHaveURL(/\/console\/workspaces\/[\da-f-]{36}$/);
  await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();
  page.off("request", trackSession);
  expect(sessionRequests).toBe(1);

  await page.goto("/workspaces/not-a-uuid/runners");
  await expect(page.getByText("Page not found.", { exact: true })).toBeVisible();
  await expect(page.getByRole("main")).toHaveCount(1);
  const pkceValue = "1".repeat(43);
  const valid = await page.goto(`/desktop-sign-in?code_challenge=${pkceValue}&state=${pkceValue}`);
  expect(valid?.status()).toBe(200);
  const authorize = page.locator('form[action="/api/desktop/authorize"]');
  await expect(authorize.getByRole("button", { name: "Open Kipivo Desktop" })).toBeVisible();
  await expect(authorize.locator('input[name="code_challenge"]')).toHaveValue(pkceValue);
  await expect(authorize.locator('input[name="state"]')).toHaveValue(pkceValue);
  await expect(page.getByRole("main")).toHaveCount(1);
});

test("old workspace bookmarks keep the route, query, and fragment", async ({ page }) => {
  await login(page);
  const workspace = new URL(page.url()).pathname;
  await page.goto(`${workspace.slice("/console".length)}/runners?source=bookmark#device`);
  await expect(page).toHaveURL(`${workspace}/runners?source=bookmark#device`);
  await expect(page.getByRole("heading", { name: "Golden runner" })).toBeVisible();
});

test("workspace navigation collapses, restores focus, and remains usable in the narrow drawer", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await login(page);
  const navigation = page.getByRole("navigation", { name: "Workspace", exact: true });
  const collapse = navigation.getByRole("button", { name: "Collapse sidebar", exact: true });
  await expect(collapse).toBeVisible();
  const rail = page.locator("aside").filter({ has: navigation });
  await expect(rail).toHaveCSS("width", "240px");
  await expect(navigation.getByText("Personal", { exact: true })).toBeVisible();
  await expect(navigation.getByRole("link", { name: "Runners", exact: true })).toHaveAttribute(
    "aria-description",
    "Online devices: 1",
  );
  await collapse.click();
  await expect(rail).toHaveCSS("width", "56px");
  const expand = navigation.getByRole("button", { name: "Expand sidebar", exact: true });
  await expect(expand).toBeFocused();
  await expand.press("Enter");
  await expect(rail).toHaveCSS("width", "240px");
  await page.screenshot({ path: testInfo.outputPath("workspace-sidebar.png") });
  const account = navigation.getByRole("button", { name: "Account", exact: true });
  await account.click();
  await page.getByRole("menuitemradio", { name: "Dark", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.getByRole("menu")).toBeHidden();
  await expect(account).toBeFocused();
  await account.click();
  await page.getByRole("menuitemradio", { name: "System", exact: true }).click();
  await expect(page.locator("html")).not.toHaveAttribute("data-theme");

  await page.setViewportSize({ width: 1023, height: 800 });
  await expect(navigation).toBeHidden();
  const menu = page.getByRole("button", { name: "Open navigation", exact: true });
  await menu.press("Enter");
  const drawer = page.getByRole("dialog", { name: "Workspace", exact: true });
  await expect(drawer.getByRole("button", { name: "Close navigation", exact: true })).toBeFocused();
  await page.screenshot({ path: testInfo.outputPath("workspace-drawer.png") });
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  await expect(menu).toBeFocused();
  await menu.click();
  await drawer.getByRole("button", { name: "Commands", exact: true }).click();
  const palette = page.getByRole("dialog", { name: "Commands", exact: true });
  await expect(palette.getByRole("combobox")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toBeFocused();
  await menu.click();
  await drawer.getByRole("link", { name: "Runners", exact: true }).click();
  await expect(page).toHaveURL(/\/runners$/);
  await expect(drawer).toBeHidden();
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

test("keeps long timeline code inside its panel during merge conflict review", async ({ page }) => {
  await writeFile(gate, "release");
  await login(page);
  const code = JSON.stringify({ name: "fixture", description: "wide code ".repeat(60) }, null, 2);
  await page.route("**/rpc/listEvents", (route) =>
    route.fulfill({
      json: {
        json: [{ seq: 1, kind: "agent.message", payload: { text: "```json\n" + code + "\n```" } }],
      },
    }),
  );
  await page.route("**/rpc/runs/get", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    if (body.json.status === "awaiting_review") body.json.errorCode = "merge_conflict";
    await route.fulfill({ response, json: body });
  });
  await dispatch(page, "Check the merge review layout");
  const codeViewport = page.getByRole("region", { name: "json", exact: true });
  const retry = page.getByRole("button", { name: "Retry merge", exact: true });
  await expect(retry).toBeVisible();
  for (const width of [1440, 1024, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const layout = await codeViewport.evaluate((element) => {
      element.scrollLeft = element.scrollWidth;
      return {
        codeFits:
          element.getBoundingClientRect().right <=
          element.closest("section")!.getBoundingClientRect().right,
        pageFits: document.documentElement.scrollWidth === document.documentElement.clientWidth,
        codeScrolls: element.scrollLeft > 0,
      };
    });
    expect(layout, `run layout at ${width}px`).toEqual({
      codeFits: true,
      pageFits: true,
      codeScrolls: true,
    });
    await retry.click({ trial: true });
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
  const viewport = page.viewportSize()!;
  const split = page.getByRole("button", { name: "Split", exact: true });
  await split.click();
  await expect(split).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("columnheader", { name: "Before" })).toBeVisible();
  const copyPath = page.getByRole("button", { name: "Copy path", exact: true });
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await copyPath.click();
  await expect(page.getByRole("status").getByText("Copied", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("kipivo-result.txt");
  await page.getByRole("button", { name: "Collapse file" }).click();
  await expect(page.getByRole("columnheader", { name: "Before" })).toBeHidden();
  const expand = page.getByRole("button", { name: "Expand file" });
  await expect(expand).toBeFocused();
  await expand.click();
  await expect(page.getByRole("columnheader", { name: "Before" })).toBeVisible();
  await page.setViewportSize({ width: 390, height: viewport.height });
  await expect(split).toBeHidden();
  await expect(page.getByRole("columnheader", { name: "Before" })).toBeHidden();
  await page.setViewportSize(viewport);
  await expect(split).toHaveAttribute("aria-pressed", "true");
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
  const history = page.getByRole("combobox", { name: "Run history" });
  await history.click();
  await expect(page.getByRole("listbox").getByRole("option")).toHaveText([
    "Latest run",
    "Run 1",
    "Run 2",
  ]);
  await page.keyboard.press("Escape");
  await expect(history).toBeFocused();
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

  await chooseOption(page, history, "Run 1");
  await expect(page).toHaveURL(/\/runs\/[\da-f-]{36}$/);
  await page.reload();
  await expect(history).toHaveText("Run 1");
  await chooseOption(page, history, "Latest run");
  await expect(page.getByRole("status").getByText("Merged", { exact: true })).toBeVisible();
});

test("continues the Bot conversation while a background run and an approval are pending", async ({
  page,
}, testInfo) => {
  const browserErrors: string[] = [];
  page.on("pageerror", (error) => browserErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") browserErrors.push(message.text());
  });
  await rm(gate, { force: true });
  try {
    await login(page);
    await page.getByRole("link", { name: "Bots", exact: true }).click();
    await page.getByRole("button", { name: "New bot" }).click();
    const create = page.getByRole("dialog", { name: "New bot" });
    const name = `Golden review bot ${testInfo.repeatEachIndex + 1}`;
    await create.getByLabel("Name", { exact: true }).fill(name);
    await create.getByLabel("Instructions").fill("Prepare small changes and let me review them.");
    await create.getByLabel("Executor").fill("mock");
    await chooseOption(
      page,
      create.getByRole("combobox", { name: "Default project" }),
      "golden-repo",
    );
    await create.getByRole("button", { name: "Create bot" }).click();
    await expect(page).toHaveURL(/\/bots\/[\da-f-]{36}$/);

    const prompt = `Write a Bot review result ${testInfo.repeatEachIndex + 1}`;
    const composer = page.getByRole("textbox", { name: `Message ${name}`, exact: true });
    const send = page.getByRole("button", { name: "Send", exact: true });
    const dispatchRun = page.getByRole("checkbox", { name: "Start a run", exact: true });
    const runtime = page.getByRole("button", { name: "Executor and model for this turn" });
    await runtime.click();
    await expect(page.getByRole("textbox", { name: "Executor", exact: true })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Model", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(runtime).toBeFocused();
    await dispatchRun.check();
    await composer.fill(prompt);
    await send.click();
    const run = page.getByRole("button", { name: /Run details/ }).first();
    await expect(run.getByText("Running", { exact: true })).toBeVisible();

    await dispatchRun.uncheck();
    await composer.fill("Keep the conversation going while the check runs.");
    await send.click();
    await expect(page.getByText("Keep the conversation going while the check runs.")).toBeVisible();
    await expect(run.getByText("Running", { exact: true })).toBeVisible();
    await writeFile(gate, "release");

    const approval = page.getByRole("article", { name: "Merge changes" });
    await expect(approval.getByText("Pending approval")).toBeVisible();
    await expect(approval.getByRole("button", { name: "Approve", exact: true })).toBeInViewport({
      ratio: 1,
    });
    await composer.fill("I can still send a message while the approval is pending.");
    await send.click();
    await expect(
      page.getByText("I can still send a message while the approval is pending."),
    ).toBeVisible();

    const contextToggle = page.getByRole("button", { name: "Context inspector", exact: true });
    const contextCard = page.getByRole("complementary", { name: "Context inspector" });
    const botList = page.getByRole("navigation", { name: "Bot conversations" });
    const originalViewport = page.viewportSize()!;
    for (const { width, height, colorScheme } of [
      { width: 1440, height: 900, colorScheme: "dark" },
      { width: 1440, height: 900, colorScheme: "light" },
      { width: 1024, height: 768, colorScheme: "dark" },
      { width: 390, height: 844, colorScheme: "dark" },
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme });
      if (colorScheme === "dark")
        await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
      else await expect(page.locator("html")).not.toHaveAttribute("data-theme", "dark");
      if (width >= 1024) await expect(botList).toBeVisible();
      else await expect(botList).toBeHidden();
      if (width >= 1280) {
        await expect(contextCard.getByText("Golden runner", { exact: true })).toBeVisible();
        await expect(contextCard.getByRole("button", { name: "Review diff" })).toBeVisible();
        expect(await contextCard.evaluate((card) => card.scrollWidth === card.clientWidth)).toBe(
          true,
        );
      } else await expect(contextCard).toBeHidden();
      await expect(composer).toBeInViewport({ ratio: 1 });
      expect(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth === innerWidth &&
            document.documentElement.scrollHeight === innerHeight,
        ),
      ).toBe(true);
      await page.screenshot({
        path: testInfo.outputPath(`bot-chat-${width}x${height}-${colorScheme}.png`),
        animations: "disabled",
      });
    }
    await page.setViewportSize(originalViewport);
    await page.emulateMedia({ colorScheme: "light" });

    const reviewRun = approval.getByRole("button", { name: "Review run", exact: true });
    await reviewRun.click();
    const evidence = page.locator("dialog:modal");
    await expect(evidence.getByRole("heading", { name: "Change review" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(reviewRun).toBeFocused();
    await approval.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(approval.getByText("Approved", { exact: true })).toBeVisible();
    await expect(run.getByText("Merged", { exact: true })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("console-wide.png") });
    const reviewDiff = contextCard.getByRole("button", { name: "Review diff" });
    await reviewDiff.click();
    await expect(evidence.getByRole("heading", { name: "Run timeline" })).toBeVisible();
    await evidence.getByRole("button", { name: "Close run details" }).click();
    await expect(reviewDiff).toBeFocused();
    await page.setViewportSize({ width: 420, height: 900 });
    const botsToggle = page.getByRole("button", { name: "Bot list" });
    await expect(botsToggle).toHaveAttribute("aria-expanded", "false");
    await botsToggle.click();
    await expect(page.getByRole("navigation", { name: "Bot conversations" })).toBeVisible();
    await botsToggle.click();
    await expect(page.getByRole("navigation", { name: "Bot conversations" })).toBeHidden();
    await page.keyboard.press("Alt+m");
    await expect(composer).toBeFocused();
    await run.click();
    await expect(page.locator("dialog:modal")).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath("console-narrow.png"),
      animations: "disabled",
    });
    await page.keyboard.press("Escape");
    await expect(run).toBeFocused();
    await contextToggle.click();
    const contextSheet = page.getByRole("dialog", { name: "Context inspector" });
    const lineageEntry = contextSheet.getByRole("button", { name: new RegExp(prompt) });
    await lineageEntry.click();
    await expect(evidence.getByRole("heading", { name: "Run timeline" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(lineageEntry).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(contextSheet).toBeHidden();
    await expect(contextToggle).toBeFocused();
    const result = execFileSync("git", ["show", "main:kipivo-result.txt"], {
      cwd: join(fixture, "repo"),
      encoding: "utf8",
    }).trim();
    expect(result).toContain(prompt);
    expect(browserErrors).toEqual([]);
  } finally {
    await writeFile(gate, "release");
  }
});

test.describe("Simplified Chinese Bot console", () => {
  test.use({ locale: "zh-CN" });

  test("creates a Bot, shows pending work in Activity, and approves the mock run", async ({
    page,
  }) => {
    await rm(gate, { force: true });
    try {
      await login(page, "项目");
      await page.getByRole("link", { name: "机器人", exact: true }).click();
      await page.getByRole("button", { name: "新建机器人" }).click();
      const create = page.getByRole("dialog", { name: "新建机器人" });
      const name = "代码审查助手";
      await create.getByLabel("名称", { exact: true }).fill(name);
      await create.getByLabel("指令", { exact: true }).fill("准备一个小改动供我审核。");
      await create.getByLabel("执行器", { exact: true }).fill("mock");
      await chooseOption(
        page,
        create.getByRole("combobox", { name: "默认项目", exact: true }),
        "golden-repo",
      );
      await create.getByRole("button", { name: "创建机器人", exact: true }).click();
      await expect(page).toHaveURL(/\/bots\/[\da-f-]{36}$/);
      await expect(page.getByText("已创建机器人", { exact: true })).toBeVisible();

      const prompt = "写入中文审查结果。";
      const composer = page.getByRole("textbox", { name: `给 ${name} 发消息`, exact: true });
      const send = page.getByRole("button", { name: "发送", exact: true });
      const dispatchRun = page.getByRole("checkbox", { name: "启动后台运行" });
      await expect(composer).toHaveAttribute("placeholder", `给 ${name} 发消息…`);
      await dispatchRun.check();
      await composer.fill(prompt);
      await send.click();
      const run = page.getByRole("button", { name: /运行详情/ }).first();
      await expect(run.getByText("运行中", { exact: true })).toBeVisible();

      await page.getByRole("link", { name: "动态", exact: true }).click();
      await expect(page.getByRole("heading", { name: "动态", exact: true })).toBeVisible();
      await expect(page.getByRole("heading", { name: "进行中的运行" })).toBeVisible();
      await expect(page.getByText("没有待审批的请求。")).toBeVisible();
      await writeFile(gate, "release");

      const activityApproval = page.getByRole("article", { name: "合并变更" });
      await expect(activityApproval.getByText("待审批", { exact: true })).toBeVisible();
      const pending = page.getByRole("region", { name: "待审批" });
      await pending.getByRole("link", { name, exact: true }).click();
      const approval = page.getByRole("article", { name: "合并变更" });
      await expect(approval.getByText("待审批", { exact: true })).toBeVisible();
      await dispatchRun.uncheck();
      await composer.fill("等待审批时可以继续发消息。");
      await send.click();
      await expect(page.getByText("等待审批时可以继续发消息。", { exact: true })).toBeVisible();
      await approval.getByRole("button", { name: "批准", exact: true }).click();
      await expect(approval.getByText("已批准", { exact: true })).toBeVisible();
      await expect(run.getByText("已合并", { exact: true })).toBeVisible();
      expect(
        execFileSync("git", ["show", "main:kipivo-result.txt"], {
          cwd: join(fixture, "repo"),
          encoding: "utf8",
        }),
      ).toContain(prompt);
    } finally {
      await writeFile(gate, "release");
    }
  });
});

test("localizes the server-rendered landing page and persists a language change without reloading", async ({
  page,
  request,
}) => {
  const chinese = await request.get("/", { headers: { "Accept-Language": "zh-CN,en;q=0.6" } });
  expect(await chinese.text()).toContain('<html lang="zh"');
  expect(await chinese.text()).toContain("从派发任务到审核变更。");
  const english = await request.get("/", { headers: { "Accept-Language": "en-US,zh;q=0.6" } });
  expect(await english.text()).toContain('<html lang="en"');
  expect(await english.text()).toContain("From task to reviewed change.");

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "From task to reviewed change." })).toBeVisible();
  const before = await page.evaluate(() => performance.timeOrigin);
  await expect(page.getByRole("combobox", { name: "Language", exact: true })).toHaveCount(0);
  const language = page.getByRole("button", { name: "Language: English", exact: true });
  await expect(language).toBeEnabled();
  await language.press("Space");
  await expect(page.getByRole("menuitemradio", { name: "English", checked: true })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "从派发任务到审核变更。" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "zh");
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(before);
  await page.reload();
  await expect(page.getByRole("heading", { name: "从派发任务到审核变更。" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "zh");
});

test("dispatches an attached file through the mock runner", async ({ page }) => {
  await writeFile(gate, "ready");
  await login(page);
  await page.getByRole("link", { name: "golden-repo main" }).click();
  await expect(page.getByRole("heading", { name: "golden-repo", exact: true })).toBeVisible();
  const tasksTab = page.getByRole("tab", { name: "Tasks", exact: true });
  const mergeStrategy = page.getByRole("combobox", { name: "Merge strategy", exact: true });
  await expect(tasksTab).toHaveAttribute("aria-selected", "true");
  await expect(mergeStrategy).toBeHidden();
  await page.getByLabel("Task prompt").fill("Review the attached fixture");
  await page.getByRole("tab", { name: "Project settings", exact: true }).click();
  await expect(mergeStrategy).toBeVisible();
  await tasksTab.click();
  await expect(page.getByLabel("Task prompt")).toHaveValue("Review the attached fixture");
  await page.getByLabel("Attach files").setInputFiles({
    name: "notes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("attached golden fixture\n"),
  });
  await expect(page.getByRole("button", { name: "Remove notes.txt" })).toBeEnabled();
  const pull = page.waitForResponse((response) =>
    /\/api\/files\/[^/]+\/meta$/.test(new URL(response.url()).pathname),
  );
  await page.getByRole("button", { name: "Dispatch task" }).click();
  await awaitReview(page);
  expect((await pull).ok()).toBe(true);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download notes.txt" }).click();
  expect((await download).suggestedFilename()).toBe("notes.txt");
});

test("public language routes render indexable metadata independent of the saved locale", async ({
  page,
  request,
}) => {
  const response = await request.get("/zh/privacy", {
    headers: { "Accept-Language": "en-US", Cookie: "kipivo_locale=en" },
  });
  expect(response.status()).toBe(200);
  const source = await response.text();
  expect(source).toContain('<html lang="zh">');
  expect(source).toContain(`rel="canonical" href="${new URL("/zh/privacy", response.url()).href}"`);
  expect(source).toContain(`hrefLang="en" href="${new URL("/en/privacy", response.url()).href}"`);
  const docsRedirect = await request.get("/zh/docs", { maxRedirects: 0 });
  expect(docsRedirect.status()).toBe(308);
  expect(docsRedirect.headers().location).toBe("https://docs.kipivo.com/zh");
  const sessionRequests: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/auth/get-session") {
      sessionRequests.push(new URL(page.url()).pathname);
    }
  });
  for (const [lang, docsLabel, signInLabel] of [
    ["en", "Docs", "Sign in"],
    ["zh", "文档", "登录"],
  ]) {
    await page.goto(`/${lang}`, { waitUntil: "networkidle" });
    await expect(page.locator("html")).toHaveAttribute("lang", lang);
    const nav = page.getByRole("banner").getByRole("navigation");
    await expect(nav.getByRole("link")).toHaveText([docsLabel, signInLabel]);
    await expect(nav.getByRole("link", { name: docsLabel })).toHaveAttribute(
      "href",
      `https://docs.kipivo.com/${lang}`,
    );
  }
  await page.goto("/zh/privacy");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("隐私政策");
  const language = page.getByRole("button", { name: "语言: 简体中文", exact: true });
  await expect(language).toBeEnabled();
  await language.press("ArrowDown");
  await expect(page.getByRole("menuitemradio", { name: "简体中文", checked: true })).toBeVisible();
  await expect(page.getByRole("menuitemradio", { name: "English" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/en\/privacy$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Privacy policy");
  await page.waitForLoadState("networkidle");
  expect(sessionRequests).toEqual([]);
  expect((await request.get("/fr/docs")).status()).toBe(404);
});

test("email registration on the Mobile authorization page resumes with consent", async ({
  baseURL,
  page,
}) => {
  const challenge = "a".repeat(43);
  const state = "b".repeat(43);
  const authorizePath = `/mobile-sign-in?code_challenge=${challenge}&state=${state}`;
  const email = "mobile-golden@example.test";
  const password = "fixture-password-for-mobile";
  const valid = await page.goto(authorizePath);
  expect(valid?.status()).toBe(200);
  await expect(page.getByLabel("Email", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Continue with GitHub" })).toHaveCount(0);
  await page.getByRole("link", { name: "Create account", exact: true }).click();
  await expect(page).toHaveURL(/\/sign-up\?/);
  expect(new URL(page.url()).searchParams.get("returnTo")).toBe(authorizePath);
  await expect(page.getByText("Use at least 12 characters.")).toBeVisible();
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByLabel("Confirm password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Create account", exact: true }).click();
  await expect(page).toHaveURL(authorizePath);
  await expect(page.getByRole("heading", { name: "Connect Kipivo Mobile" })).toBeVisible();
  const consent = page.locator('form[action="/api/mobile/authorize"]');
  await expect(consent.getByRole("button", { name: "Open Kipivo Mobile" })).toBeVisible();
  await expect(consent.locator('input[name="code_challenge"]')).toHaveValue(challenge);
  await expect(consent.locator('input[name="state"]')).toHaveValue(state);

  await page.context().clearCookies();
  await page.goto("/device");
  await page.getByRole("link", { name: "Sign in to Kipivo" }).click();
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  const device = await page.request.post("/api/auth/device/code", {
    data: { client_id: "kipivo-cli", runner_name: "Mobile authorization fixture" },
    headers: { Origin: new URL(baseURL!).origin },
  });
  expect(device.ok()).toBe(true);
  const { user_code: userCode } = (await device.json()) as { user_code: string };
  await page.getByLabel("Code from your terminal").fill(userCode);
  await page.getByRole("button", { name: "Review request" }).click();
  await expect(page.getByRole("button", { name: "Approve runner" })).toBeVisible();
});

test("changes console appearance and language without reloading", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await login(page);
  await expect(page.getByRole("button", { name: "Account", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  const appearance = page.getByRole("combobox", { name: "Appearance", exact: true });
  const document = page.locator("html");
  await expect(appearance).toHaveText("System");
  await expect(document).toHaveCSS("color-scheme", "light dark");
  const timeOrigin = await page.evaluate(() => performance.timeOrigin);
  await chooseOption(page, appearance, "Light");
  await expect(document).toHaveCSS("color-scheme", "light");
  await chooseOption(page, appearance, "Dark");
  await expect(document).toHaveCSS("color-scheme", "dark");
  await chooseOption(
    page,
    page.getByRole("combobox", { name: "Language", exact: true }),
    "简体中文",
  );
  await expect(document).toHaveAttribute("lang", "zh");
  await expect(page.getByRole("link", { name: "运行节点", exact: true })).toBeVisible();
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(timeOrigin);
  await page.reload();
  const localizedAppearance = page.getByRole("combobox", { name: "外观", exact: true });
  await expect(localizedAppearance).toHaveText("深色");
  await expect(document).toHaveCSS("color-scheme", "dark");
  await chooseOption(page, localizedAppearance, "跟随系统");
  await expect(document).toHaveCSS("color-scheme", "light dark");

  await page.route("**/api/auth/sign-out", (route) => route.fulfill({ status: 500 }));
  await page.getByRole("button", { name: "账号", exact: true }).click();
  await page.getByRole("menuitem", { name: "退出登录", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "退出登录失败。" })).toBeVisible();
  await page.getByRole("link", { name: "Kipivo", exact: true }).click();
  await expect(page.getByRole("heading", { name: "项目", exact: true })).toBeVisible();
});

test("waits for an approved plan before editing and accepts only supported run input", async ({
  page,
}) => {
  await login(page);
  await page.getByRole("link", { name: "golden-repo main" }).click();
  await page.getByRole("combobox", { name: "Execution flow" }).click();
  await page.getByRole("option", { name: "Wait for Go" }).click();
  await page.getByLabel("Task prompt").fill("Review a plan before recording the result");
  await page.getByRole("button", { name: "Dispatch task" }).click();
  const plan = page.getByRole("article", { name: "Plan review" });
  await expect(plan.getByRole("heading", { name: "Proposed plan" })).toBeVisible();
  await expect(page.getByText("Write result", { exact: true })).toHaveCount(0);
  await page
    .getByRole("textbox", { name: "Message to the running Agent" })
    .fill("Include the test");
  await page.getByRole("button", { name: "Steer now" }).click();
  await expect(page.getByText("Steer message submitted", { exact: true })).toBeVisible();
  await page
    .getByRole("textbox", { name: "Message to the running Agent" })
    .fill("Finish with docs");
  await page.getByRole("button", { name: "Queue next turn" }).click();
  await expect(page.getByText("Follow-up queued", { exact: true })).toBeVisible();
  await plan.getByRole("textbox", { name: "Note (optional)" }).fill("Add the newest requirements");
  await plan.getByRole("button", { name: "Send back with note" }).click();
  await expect(plan.getByRole("heading", { name: "Revised plan" })).toBeVisible();
  await expect(plan.getByText("Add the newest requirements", { exact: true })).toBeVisible();
  await expect(page.getByText("Write result", { exact: true })).toHaveCount(0);
  await writeFile(gate, "");
  await plan.getByRole("button", { name: "Approve and start" }).click();
  await awaitReview(page);
  await expect(page.getByRole("button", { name: "Steer now" })).toHaveCount(0);
});
