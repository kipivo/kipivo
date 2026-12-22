import { expect, test, type Page } from "@playwright/test";
import { withinAuthLimit } from "./auth-window.js";

test.use({ locale: "en-US" });

async function changeLanguage(
  page: Page,
  language: "en" | "zh-CN",
  surface: "account" | "landing" = "account",
) {
  const chinese = language === "zh-CN";
  await page.getByRole("button", { name: /^(Language|语言)$/ }).click();
  await page.getByRole("menuitemradio", { name: chinese ? "简体中文" : "English" }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", language);
  const title =
    surface === "landing"
      ? chinese
        ? "Kipivo — 本地编程智能体"
        : "Kipivo — Local coding agent"
      : chinese
        ? "Kipivo 账号"
        : "Kipivo account";
  await expect(page).toHaveTitle(title);
}

test("server localizes the first document and varies the response by locale inputs", async ({
  request,
}) => {
  const landing = await request.get("/", { headers: { "accept-language": "zh-CN,en;q=0.7" } });
  expect(landing.ok()).toBeTruthy();
  const vary = landing.headers().vary?.toLowerCase().split(/,\s*/);
  expect(vary).toEqual(expect.arrayContaining(["cookie", "accept-language"]));
  const landingHtml = await landing.text();
  expect(landingHtml).toMatch(/<html\b[^>]*lang="zh-CN"/);
  expect(landingHtml).toContain("<title>Kipivo — 本地编程智能体</title>");
  expect(landingHtml).toContain("始终由你掌控的本地编程智能体。");

  const account = await request.get("/login", {
    headers: { "accept-language": "zh-CN,en;q=0.7" },
  });
  expect(account.ok()).toBeTruthy();
  const accountHtml = await account.text();
  expect(accountHtml).toMatch(/<html\b[^>]*lang="zh-CN"/);
  expect(accountHtml).toContain("<title>Kipivo 账号</title>");
  expect(accountHtml).toContain("登录 Kipivo");

  const fallback = await request.get("/", { headers: { "accept-language": "fr-FR" } });
  expect(await fallback.text()).toMatch(/<html\b[^>]*lang="en"/);
});

test("landing page renders localized content, interactive workbench, navigates to account, and fits narrow viewports", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/");
  await expect(page).toHaveTitle("Kipivo — Local coding agent");
  await expect(
    page.getByRole("heading", {
      level: 1,
      name: "A local coding agent that stays under your control.",
    }),
  ).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

  // Exercise the interactive workbench demo and surface tabs after hydration.
  await expect(page.getByRole("button", { name: "Language" })).toBeEnabled();
  await page.getByRole("button", { name: "Pi", exact: true }).click();
  await expect(page.getByText("Pi RPC session")).toBeVisible();
  await page.getByRole("button", { name: /3 steps/ }).click();
  await expect(page.getByText("Read file · chat/library.rs")).toBeVisible();
  await page.getByRole("button", { name: "Approve once" }).click();
  await expect(page.getByText("Applied once")).toBeVisible();
  await expect(page.getByText(/stayed Read-only/)).toBeVisible();
  await page.getByRole("button", { name: "Reset preview" }).click();
  await expect(page.getByText("Awaiting confirmation")).toBeVisible();

  await page.getByRole("tab", { name: "Command line" }).click();
  await expect(page.getByText("git diff HEAD~1 | pnpm dev chat --project .")).toBeVisible();
  await page.getByRole("tab", { name: "Background daemon" }).click();
  await expect(page.getByText("Audit workspace security boundaries")).toBeVisible();

  await page.getByRole("button", { name: "Reset", exact: true }).click();
  await expect(page.getByText("2 of 6 boundaries active")).toBeVisible();
  await page.getByRole("button", { name: "Connect all", exact: true }).click();
  await expect(page.getByText("6 of 6 boundaries active")).toBeVisible();

  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.getByText(/Inspected 2 files in read-only mode/)).toBeVisible();

  await changeLanguage(page, "zh-CN", "landing");
  await expect(
    page.getByRole("heading", { level: 1, name: "始终由你掌控的本地编程智能体。" }),
  ).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

  await page.getByRole("link", { name: "登录", exact: true }).first().click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page).toHaveTitle("Kipivo 账号");
  await expect(page.getByRole("heading", { name: "登录 Kipivo" })).toBeVisible();

  await page.getByRole("link", { name: "Kipivo", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page).toHaveTitle("Kipivo — 本地编程智能体");
});

test("a new account survives reload and can sign out and sign back in", async ({ page }) => {
  const email = `web-${crypto.randomUUID()}@example.test`;
  const password = crypto.randomUUID();
  const signIn = page.getByRole("button", { name: "Sign in", exact: true });
  const create = page.getByRole("button", { name: "Create account" });
  const emailField = page.getByLabel("Email", { exact: true });
  const passwordField = page.getByLabel("Password", { exact: true });
  const welcome = page.getByRole("heading", { name: "Welcome, Ada" });

  const favicon = await page.request.get("/favicon.svg");
  expect(favicon.ok()).toBeTruthy();
  expect(favicon.headers()["content-type"]).toContain("image/svg+xml");
  await page.goto("/login");
  await expect(signIn).toBeEnabled();
  await create.click();
  await page.getByLabel("Name", { exact: true }).fill("Ada");
  await emailField.fill(email);
  await passwordField.fill(password);
  await create.click();
  await expect(welcome).toBeVisible();
  await expect(page.getByText(email)).toBeVisible();

  await page.reload();
  await expect(welcome).toBeVisible();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(signIn).toBeEnabled();
  await page.reload();
  await expect(signIn).toBeEnabled();

  await emailField.fill(email);
  await passwordField.fill("incorrect-password");
  await signIn.click();
  await expect(page.getByRole("alert")).toContainText("email or password is incorrect");
  await changeLanguage(page, "zh-CN");
  await expect(page.getByRole("alert")).toContainText("邮箱或密码不正确");
  await expect(page.getByLabel("邮箱", { exact: true })).toHaveValue(email);
  await page.getByLabel("密码", { exact: true }).fill(password);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  const greeting = page.getByRole("heading", { name: "欢迎，Ada" });
  await expect(greeting).toBeVisible();

  // A saved preference must beat the browser's English Accept-Language on the server too.
  const hydrationProblem = /hydrat(?:ion|ed|ing)|Minified React error #418/i;
  let hydrationFailed = false;
  page.on("console", (message) => {
    if (message.type() === "error" && hydrationProblem.test(message.text())) hydrationFailed = true;
  });
  page.on("pageerror", (error) => {
    if (hydrationProblem.test(error.message)) hydrationFailed = true;
  });
  const response = await page.reload();
  expect(await response?.text()).toMatch(/<html\b[^>]*lang="zh-CN"/);
  await expect(greeting).toBeVisible();
  expect(hydrationFailed).toBe(false);
  // Simulate a failed server confirmation while applying real cookie expiry.
  await page.route("**/api/auth/sign-out", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      status: 503,
      json: { code: "SESSION_REVOCATION_FAILED", message: "Unconfirmed" },
    });
  });
  await page.setViewportSize({ width: 320, height: 640 });
  await page.getByRole("button", { name: "退出登录" }).press("Enter");
  await expect(page.getByRole("heading", { name: "登录 Kipivo" })).toBeVisible();
  await expect(page.getByRole("alert")).toContainText("无法确认服务器上的会话");
  await changeLanguage(page, "en");
  await expect(page.getByRole("alert")).toContainText("Server sign-out couldn’t be confirmed");
  await page.reload();
  await expect(signIn).toBeEnabled();
});

test("field errors follow the chosen language and focus the first invalid input", async ({
  page,
}) => {
  let submitted = false;
  await page.route("**/api/auth/**", async (route) => {
    submitted = true;
    await route.abort();
  });
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/login");
  await changeLanguage(page, "zh-CN");
  const signIn = page.getByRole("button", { name: "登录", exact: true });
  const email = page.locator("input[name=email]");
  const password = page.locator("input[name=password]");
  await signIn.click();
  await expect(email).toBeFocused();
  await expect(email).toHaveAccessibleDescription("请输入邮箱地址。");
  await email.fill("example");
  await signIn.click();
  await expect(email).toHaveAccessibleDescription("请输入有效的邮箱地址。");
  await changeLanguage(page, "en");
  await expect(email).toHaveAccessibleDescription("Enter a valid email address.");
  await expect(email).toHaveValue("example");
  await email.fill("ada@example.test");
  await expect(email).not.toHaveAttribute("aria-invalid", "true");
  await email.press("Enter");
  await expect(password).toBeFocused();
  await expect(password).toHaveAccessibleDescription("Enter your password.");
  await page.getByRole("button", { name: "Create account" }).click();
  const name = page.getByLabel("Name", { exact: true });
  await name.fill("  ");
  await name.press("Enter");
  await expect(name).toHaveAccessibleDescription("Enter a name for your account.");
  await name.fill("Ada");
  await password.fill("short");
  await password.press("Enter");
  await expect(password).toHaveAccessibleDescription(
    "Use at least 8 characters for your password.",
  );
  await changeLanguage(page, "zh-CN");
  await expect(password).toHaveAccessibleDescription("密码至少需要 8 个字符。");
  await expect(password).toHaveValue("short");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  expect(submitted).toBe(false);
});

test("a rate limit notice changes language without resubmitting the form", async ({ page }) => {
  let submissions = 0;
  await page.route("**/api/auth/sign-in/email", async (route) => {
    submissions++;
    await route.fulfill({
      status: 429,
      headers: { "X-Retry-After": "10" },
      json: { message: "Too many requests" },
    });
  });
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill("local@example.test");
  await page.getByLabel("Password", { exact: true }).fill(crypto.randomUUID());
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Too many attempts");
  await changeLanguage(page, "zh-CN");
  await expect(page.getByRole("alert")).toContainText("尝试次数过多");
  expect(submissions).toBe(1);
});

test("mobile sign-up fits and remembers appearance choices", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 720 });
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/login");
  await expect(page.getByRole("button", { name: "Sign in" })).toBeEnabled();
  const dark = page.getByRole("radio", { name: "Dark" });
  await dark.check();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.reload();
  await expect(dark).toBeChecked();
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Create your account" })).toBeVisible();
  await page.getByLabel("Name", { exact: true }).fill("Ada");
  await page.getByLabel("Password", { exact: true }).fill("draft-value");
  await changeLanguage(page, "zh-CN");
  await expect(page.getByRole("heading", { name: "创建你的账号" })).toBeVisible();
  await expect(page.getByLabel("姓名", { exact: true })).toHaveValue("Ada");
  await expect(page.getByLabel("密码", { exact: true })).toHaveValue("draft-value");
  await page.getByRole("button", { name: "显示密码" }).click();
  await expect(page.getByLabel("密码", { exact: true })).toHaveAttribute("type", "text");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await changeLanguage(page, "en");
  await expect(page.getByRole("button", { name: "Hide password" })).toBeVisible();
  await page.getByRole("radio", { name: "System" }).check();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
});

test("web tabs share language changes without losing an in-progress account form", async ({
  page,
  context,
}) => {
  await page.goto("/login");
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Ada");
  // Simulate a preference cookie expiring while its previous storage value remains.
  await page.evaluate(() => localStorage.setItem("kipivo.locale", "zh-CN"));
  const other = await context.newPage();
  await other.goto("/login");
  await expect(other.getByRole("button", { name: "Sign in", exact: true })).toBeEnabled();
  await changeLanguage(other, "zh-CN");
  await expect(page.getByLabel("姓名", { exact: true })).toHaveValue("Ada");
  await expect(page).toHaveTitle("Kipivo 账号");
  await changeLanguage(page, "en");
  await expect(other.getByRole("heading", { name: "Sign in to Kipivo" })).toBeVisible();
});

test("a late page catches the language selected after its initial HTML was rendered", async ({
  page,
  context,
}) => {
  await page.goto("/login");
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeEnabled();
  const late = await context.newPage();
  await late.route(
    "**/login",
    async (route) => {
      const response = await route.fetch();
      await changeLanguage(page, "zh-CN");
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  const response = await late.goto("/login");
  expect(await response?.text()).toMatch(/<html\b[^>]*lang="en"/);
  await expect(late.getByRole("heading", { name: "登录 Kipivo" })).toBeVisible();
  await expect(late).toHaveTitle("Kipivo 账号");
});

test("a restored page catches a missed language change without resetting the form", async ({
  page,
  context,
}) => {
  await page.goto("/login");
  const email = page.locator("input[name=email]");
  await email.fill("draft@example.test");

  // Simulate a page restored from the back-forward cache after another tab changed the cookie.
  await context.addCookies([{ name: "kipivo.locale", value: "zh-CN", url: page.url() }]);
  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  });
  await expect(page).toHaveTitle("Kipivo 账号");
  await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
  await expect(email).toHaveValue("draft@example.test");
  expect(await page.evaluate(() => localStorage.getItem("kipivo.locale"))).toBeNull();
});

test("receiving a language update never republishes an old preference", async ({
  page,
  context,
}) => {
  await page.goto("/login");
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeEnabled();
  const sender = await context.newPage();
  await sender.goto("/login");
  await sender.evaluate(() => localStorage.setItem("kipivo.locale", "zh-CN"));
  await expect(page).toHaveTitle("Kipivo 账号");
  expect((await context.cookies()).some(({ name }) => name === "kipivo.locale")).toBe(false);

  // Replay an earlier event after the latest value is already committed.
  const saved = await page.evaluate(async () => {
    const key = "kipivo.locale";
    window.dispatchEvent(
      new StorageEvent("storage", { key, newValue: "en", storageArea: localStorage }),
    );
    await new Promise(requestAnimationFrame);
    return localStorage.getItem(key);
  });
  expect(saved).toBe("zh-CN");
  await expect(page).toHaveTitle("Kipivo 账号");
});

test("language changes stay usable when preference storage is blocked", async ({ page }) => {
  await page.addInitScript(() => {
    function blocked(): never {
      throw new DOMException("Preferences are blocked", "SecurityError");
    }
    Object.defineProperty(window, "localStorage", { get: blocked });
    Object.defineProperty(document, "cookie", { get: blocked, set: blocked });
  });
  await page.goto("/login");
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeEnabled();
  await changeLanguage(page, "zh-CN");
  await expect(page.getByRole("heading", { name: "登录 Kipivo" })).toBeVisible();
  await changeLanguage(page, "en");
});

test.describe("Chinese browser", () => {
  test.use({ locale: "zh-CN" });
  test("a missing page keeps its negotiated language when returning home", async ({ page }) => {
    const response = await page.goto("/missing-page");
    expect(response?.status()).toBe(404);
    expect(await response?.text()).toMatch(/<html\b[^>]*lang="zh-CN"/);
    await expect(page.getByRole("heading", { name: "找不到此页面" })).toBeVisible();
    await page.getByRole("link", { name: "返回 Kipivo" }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: "始终由你掌控的本地编程智能体。" }),
    ).toBeVisible();
  });
});

test("a desktop request survives web sign-up, requires confirmation and can be declined", async ({
  page,
  request,
}) => {
  const origin = "tauri://localhost";
  const client = { client_id: "kipivo-desktop" };
  async function start() {
    const response = await request.post("/api/auth/device/code", {
      headers: { origin },
      data: client,
    });
    expect(response.status()).toBe(200);
    const { verification_uri_complete, user_code, device_code } = await response.json();
    return {
      link: verification_uri_complete,
      code: user_code.slice(0, 4) + "-" + user_code.slice(4),
      exchange: () =>
        request.post("/api/auth/device/token", {
          headers: { origin },
          data: {
            ...client,
            device_code,
            grant_type: "urn:ietf:params:oauth:grant-type:device_code",
          },
        }),
    };
  }

  const login = await start();
  const email = `desktop-${crypto.randomUUID()}@example.test`;
  await page.setViewportSize({ width: 320, height: 640 });
  const documentResponse = await page.goto(login.link);
  expect(documentResponse?.headers()["referrer-policy"]).toBe("no-referrer");
  expect(documentResponse?.headers()["content-security-policy"]).toContain(
    "frame-ancestors 'none'",
  );
  const create = page.getByRole("button", { name: "Create account" });
  await create.click();
  await page.getByLabel("Name", { exact: true }).fill("Ada");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(crypto.randomUUID());
  await create.press("Enter");
  await expect(page.getByText(login.code)).toBeVisible();
  await expect(page.getByText(email, { exact: false })).toBeVisible();
  await page.reload();
  await changeLanguage(page, "zh-CN");
  await expect(page.getByText(login.code)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.getByRole("button", { name: "验证码一致，确认登录" }).press("Enter");
  await expect(page.getByRole("status")).toContainText("已确认登录");
  const approved = await login.exchange();
  expect(approved.status()).toBe(200);
  const { access_token } = await approved.json();
  const headers = { authorization: "Bearer " + access_token, origin };
  const session = await request.get("/api/auth/get-session", { headers });
  expect((await session.json())?.user?.email).toBe(email);
  expect((await request.post("/api/auth/sign-out", { headers, data: {} })).status()).toBe(200);
  await page.reload();
  await expect(page.getByRole("alert")).toContainText("验证码无效");
  await expect(page.getByRole("button", { name: "验证码一致，确认登录" })).toHaveCount(0);

  const denied = await start();
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto("/device");
  await changeLanguage(page, "en");
  const field = page.getByLabel("Code from Kipivo Desktop");
  const pasted = `  ${denied.code.toLowerCase().replace("-", " - ")}  `;
  await field.fill(pasted);
  await expect(field).toHaveValue(pasted);
  await field.press("Enter");
  await expect(page.getByText(denied.code)).toBeVisible();
  await page.getByRole("button", { name: "Decline" }).click();
  await expect(page.getByRole("status")).toContainText("Sign-in declined");
  expect((await (await denied.exchange()).json()).error).toBe("access_denied");
  await page.getByRole("link", { name: "Return to Kipivo" }).click();
  await expect(page.getByRole("heading", { name: "Welcome, Ada" })).toBeVisible();
});

test("account settings update profile, change password, revoke desktop sessions and handle reset links", async ({
  page,
  playwright,
  request,
  baseURL,
}) => {
  const origin = new URL(baseURL!).origin;
  const email = `settings-${crypto.randomUUID()}@example.test`;
  const password = crypto.randomUUID();
  const nextPassword = crypto.randomUUID();
  async function submit(path: "sign-in" | "sign-up", name: string) {
    const response = await withinAuthLimit(async () => {
      const posted = page.waitForResponse("**/api/auth/" + path + "/email");
      await page.getByRole("button", { name, exact: true }).click();
      return posted;
    });
    expect(response.status()).toBe(200);
  }

  // 1. Register and sign in on the web app at a narrow viewport.
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto("/login");
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Ada");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await submit("sign-up", "Create account");
  await expect(page.getByRole("heading", { name: "Welcome, Ada" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

  // 2. Rename profile and verify persistence across reload.
  await page.getByLabel("Name", { exact: true }).fill("Ada Lovelace");
  await page.getByRole("button", { name: "Save name" }).click();
  await expect(page.getByRole("heading", { name: "Welcome, Ada Lovelace" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Welcome, Ada Lovelace" })).toBeVisible();

  // 3. Approve a desktop session, verify it appears under Active sessions, and revoke it remotely.
  const desktopOrigin = "tauri://localhost";
  const codeResponse = await request.post("/api/auth/device/code", {
    headers: { origin: desktopOrigin },
    data: { client_id: "kipivo-desktop" },
  });
  expect(codeResponse.status()).toBe(200);
  const { verification_uri_complete, device_code } = await codeResponse.json();
  await page.goto(verification_uri_complete);
  await page.getByRole("button", { name: "Codes match, sign in" }).click();
  await expect(page.getByRole("status")).toContainText("Sign-in approved");
  const tokenResponse = await request.post("/api/auth/device/token", {
    headers: { origin: desktopOrigin, "user-agent": "Kipivo-Desktop/1.0" },
    data: {
      client_id: "kipivo-desktop",
      device_code,
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    },
  });
  expect(tokenResponse.status()).toBe(200);
  const { access_token } = await tokenResponse.json();
  const desktopHeaders = { authorization: "Bearer " + access_token, origin: desktopOrigin };
  expect(
    (await (await request.get("/api/auth/get-session", { headers: desktopHeaders })).json())?.user
      ?.email,
  ).toBe(email);

  // A browser containing the product name is still a separate browser session.
  const browserName = "ExampleBrowser/1.0 (Kipivo Help)";
  const otherBrowser = await playwright.request.newContext({ baseURL, userAgent: browserName });
  try {
    const signedIn = await otherBrowser.post("/api/auth/sign-in/email", {
      headers: { origin },
      data: { email, password },
    });
    expect(signedIn.status()).toBe(200);
  } finally {
    await otherBrowser.dispose();
  }

  await page.goto("/login");
  // The desktop token exchange identifies the device independently of the approving browser.
  const sessions = page.getByRole("listitem").filter({
    has: page.getByRole("button", { name: "Revoke", exact: true }),
  });
  const current = sessions.getByText("This browser", { exact: true });
  await expect(sessions).toHaveCount(3);
  await expect(current).toBeVisible();
  await expect(sessions.getByText("Kipivo Desktop", { exact: true })).toBeVisible();
  await sessions.filter({ hasText: browserName }).getByRole("button", { name: "Revoke" }).click();
  await expect(sessions).toHaveCount(2);
  await expect(sessions.getByText("Kipivo Desktop", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Revoke other sessions" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Signed out 1 other sessions" }),
  ).toBeVisible();
  await expect(sessions).toHaveCount(1);
  await expect(current).toBeVisible();
  expect(
    await (await request.get("/api/auth/get-session", { headers: desktopHeaders })).json(),
  ).toBeNull();

  // 4. Change password, sign out, and sign back in with the new password.
  await page.getByLabel("Current password", { exact: true }).fill(password);
  await page.getByLabel("New password", { exact: true }).fill(nextPassword);
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Password updated" })).toBeVisible();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeEnabled();

  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(nextPassword);
  await submit("sign-in", "Sign in");
  await expect(page.getByRole("heading", { name: "Welcome, Ada Lovelace" })).toBeVisible();

  // 5. Revoking the current session through RPC has the same local-only warning as sign-out.
  await page.route("**/api/rpc/sessions/revoke", async (route) => {
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    await route.fulfill({
      response,
      status: 503,
      json: { json: { defined: true, code: "SESSION_REVOCATION_FAILED", message: "Unconfirmed" } },
    });
  });
  await sessions
    .filter({ hasText: "This browser" })
    .getByRole("button", { name: "Revoke" })
    .click();
  await expect(page.getByRole("alert")).toContainText("Server sign-out couldn’t be confirmed");
  await page.reload();
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeEnabled();

  // 6. Missing/invalid password reset token route shows a localized alert with security headers.
  const resetResponse = await page.goto("/reset-password?error=INVALID_TOKEN");
  expect(resetResponse?.headers()["content-security-policy"]).toContain("frame-ancestors 'none'");
  expect(resetResponse?.headers()["referrer-policy"]).toBe("no-referrer");
  await expect(page.getByRole("alert")).toContainText("invalid or has expired");
});
