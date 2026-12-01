import { expect, test } from "@playwright/test";

test("approves a CLI device code through a native browser form", async ({ page, baseURL }) => {
  const login = await page.request.post("/api/auth/dev-login", {
    data: { username: "device-form" },
    headers: { Origin: new URL(baseURL!).origin },
  });
  expect(login.ok()).toBe(true);
  const device = await page.request.post("/api/auth/device/code", {
    data: { client_id: "kipivo-cli", runner_name: "Browser device fixture" },
    headers: { Origin: new URL(baseURL!).origin },
  });
  expect(device.ok()).toBe(true);
  const { user_code: userCode } = (await device.json()) as { user_code: string };

  await page.goto("/device");
  await page.getByLabel("Code from your terminal").fill(userCode);
  await page.getByRole("button", { name: "Review request" }).click();
  await expect(
    page.getByText("Register runner Browser device fixture", { exact: false }),
  ).toBeVisible();
  const submitted = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/device" && response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Approve runner" }).click();
  expect((await submitted).status()).toBe(200);
  await expect(page.getByText("Runner approved.", { exact: false })).toBeVisible();
});
