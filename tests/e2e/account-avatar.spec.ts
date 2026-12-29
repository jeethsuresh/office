import { test, expect } from "@playwright/test";

for (const size of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`signed-in profile next to Share at ${size.width}px; broken images fall back to initials`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    const user = {
      issuer: "https://gravitas.example",
      sub: "stable-account",
      name: "Ada Lovelace",
      picture: "/auth/gravitas/picture",
    };
    await page.route("**/auth/gravitas/config", (route) =>
      route.fulfill({
        json: { enabled: true, defaultDomain: "gravitas.example" },
      }),
    );
    await page.route("**/auth/gravitas/session", (route) =>
      route.fulfill({ json: { user } }),
    );
    await page.route("**/auth/gravitas/picture", (route) =>
      route.fulfill({
        contentType: "image/png",
        body: Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1sAAAAASUVORK5CYII=",
          "base64",
        ),
      }),
    );
    await page.goto("/#document=welcome");
    const avatar = page.locator(".account-avatar");
    await expect(avatar).toBeVisible();
    await expect(avatar).toHaveAttribute("aria-label", "Ada Lovelace");
    await expect(avatar.locator("img")).toBeVisible();
    const menu = page.getByRole("button", { name: "Account menu: Ada Lovelace" });
    await expect(page.locator(".share-button + .account-menu")).toBeVisible();
    await expect(menu).toHaveAttribute("title", "Ada Lovelace");
    await expect(page.locator(".office-session-bar")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Sign out of Office" })).toBeHidden();
    await menu.click();
    await expect(menu).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByText("Ada Lovelace", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Sign out of Office" })).toBeVisible();
    await expect(page.getByLabel("App and offline settings")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveAttribute("aria-expanded", "false");
    await expect(menu).toBeFocused();
    await menu.click();
    await page.locator(".header-brand").click();
    await expect(menu).toHaveAttribute("aria-expanded", "false");
    await page.route("**/auth/gravitas/picture", (route) =>
      route.fulfill({ status: 404 }),
    );
    await page.reload();
    await expect(avatar).toHaveText("AL");
    user.picture = "";
    user.name = "";
    await page.reload();
    await expect(avatar).toHaveText("?");
    await expect(page.locator("body")).not.toContainText("Guest account");
  });
}

test("account dropdown preserves sign-out and reports errors", async ({ page }) => {
  const user = { issuer: "https://gravitas.example", sub: "stable-account", name: "Ada Lovelace" };
  await page.route("**/auth/gravitas/config", (route) =>
    route.fulfill({ json: { enabled: true, defaultDomain: "gravitas.example" } }),
  );
  await page.route("**/auth/gravitas/session", (route) =>
    route.fulfill({ json: { user } }),
  );
  let attempts = 0;
  await page.route("**/auth/gravitas/logout", async (route) => {
    expect(route.request().method()).toBe("POST");
    expect(route.request().headers()["x-gravitas-csrf"]).toBe("1");
    await route.fulfill({ status: ++attempts === 1 ? 500 : 200, json: {} });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Account menu: Ada Lovelace" }).click();
  const signOut = page.getByRole("button", { name: "Sign out of Office" });
  await signOut.click();
  await expect(page.getByText("Sign-out failed. Please try again.")).toBeVisible();
  await signOut.click();
  await expect(page.getByRole("heading", { name: "A place to work together." })).toBeVisible();
  expect(attempts).toBe(2);
});
