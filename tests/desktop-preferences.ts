import type { Page } from "@playwright/test";

export async function setPreference(page: Page, name: string, next = false) {
  await page.getByRole("button", { name: /^(Settings|设置)$/ }).click();
  const choice = page
    .getByRole("dialog", { name: /^(Settings|设置)$/ })
    .getByRole("radio", { name, exact: true });
  if (next) await choice.press("ArrowRight");
  else await choice.check();
  await page.keyboard.press("Escape");
}
