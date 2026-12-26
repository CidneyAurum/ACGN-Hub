import { expect, test } from "./fixtures";

test("uses one persisted theme for the settings, anime, manga and other pages", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/#/settings");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.getByRole("radio", { name: "深色", exact: true })).toBeChecked();
  await page.getByRole("radio", { name: "跟随系统" }).check();
  await page.getByRole("button", { name: "保存外观" }).click();
  const html = page.locator("html");
  const save = page.getByRole("button", { name: "保存外观" });
  await expect(html).toHaveAttribute("data-theme", "light");
  await expect(page.getByRole("radio", { name: "跟随系统" })).toBeChecked();

  await page.getByRole("radio", { name: "深色", exact: true }).check();
  await save.click();
  await expect(html).toHaveAttribute("data-theme", "dark");
  await expect(page.getByRole("status").filter({ hasText: "外观已保存" })).toBeVisible();
  await expect(page.locator(".settings-appearance")).toHaveCSS("background-color", "rgb(26, 26, 36)");

  await page.getByRole("navigation", { name: "主导航" }).getByRole("link", { name: "发现" }).click();
  await expect(page.locator(".anime-discovery")).toBeVisible();
  await expect(html).toHaveAttribute("data-theme", "dark");
  await page.getByRole("navigation", { name: "发现作品分类" }).getByRole("button", { name: "漫画" }).click();
  await expect(page.locator(".book-discovery")).toBeVisible();
  await expect(page.locator(".anime-shell")).toHaveCSS("background-color", "rgb(16, 16, 22)");
  await page.reload();
  await expect(html).toHaveAttribute("data-theme", "dark");
  await page.getByRole("navigation", { name: "主导航" }).getByRole("link", { name: "找资源" }).click();
  await expect(page.locator(".resource-search-panel")).toHaveCSS("background-color", "rgb(26, 26, 36)");

  await page.goto("/#/settings");
  await expect(page.getByRole("radio", { name: "深色", exact: true })).toBeChecked();
  await page.getByRole("radio", { name: "跟随系统" }).check();
  await save.click();
  await expect(html).toHaveAttribute("data-theme", "light");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(html).toHaveAttribute("data-theme", "dark");

  await page.getByRole("radio", { name: "浅色", exact: true }).check();
  await page.getByRole("button", { name: "保存设置", exact: true }).click();
  await expect(html).toHaveAttribute("data-theme", "light");
  await page.reload();
  await expect(page.getByRole("radio", { name: "浅色", exact: true })).toBeChecked();
  await expect(html).toHaveAttribute("data-theme", "light");
});
