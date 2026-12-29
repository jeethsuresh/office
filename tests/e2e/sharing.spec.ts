import { test, expect, type Browser, type Page } from "@playwright/test";
import {
  execFileSync,
  spawn,
  type ChildProcessWithoutNullStreams,
} from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";

let server: ChildProcessWithoutNullStreams;
let directory: string;
let url: string;
test.beforeAll(async () => {
  test.setTimeout(120_000);
  directory = await mkdtemp(path.join(tmpdir(), "office-sharing-"));
  const binary = path.join(
    directory,
    "sharing.test" + (process.platform === "win32" ? ".exe" : ""),
  );
  execFileSync("go", ["test", "-c", "-o", binary, "./internal/server"], {
    cwd: "backend",
  });
  server = spawn(binary, ["-test.run=^TestSharingBrowserFixture$"], {
    env: {
      ...process.env,
      OFFICE_SHARING_TEST_WEB: path.resolve("apps/web/dist"),
    },
  });
  server.stderr.pipe(process.stderr);
  const lines = createInterface({ input: server.stdout });
  const [line] = await once(lines, "line");
  url = JSON.parse(line).url;
  lines.close();
});
test.afterAll(async () => {
  if (server?.exitCode === null) {
    const done = once(server, "exit");
    server.stdin.end();
    await done;
  }
  if (directory) await rm(directory, { recursive: true, force: true });
});
async function open(browser: Browser, identity?: string, width = 1350) {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  if (identity)
    await page
      .context()
      .addCookies([{ name: "fixture", value: identity, url }]);
  return page;
}
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const shared = (page: Page) =>
  page
    .getByRole("navigation", { name: "Workspace navigation" })
    .getByRole("button", { name: "Shared with Me", exact: true });

test("private homes, folder invitations, public visits, role changes and live revocation", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const owner = await open(browser, "owner");
  const reader = await open(browser, "reader", 390);
  const visitor = await open(browser, "visitor");
  const guest = await open(browser);
  try {
    await reader.goto(url);
    await expect(reader.getByRole("heading", { name: "Home" })).toBeVisible();
    await expect(button(reader, "Open folder: Studio")).toHaveCount(0);
    await button(reader, "New document").click();
    await reader.getByLabel("Name", { exact: true }).fill("Personal draft");
    await button(reader, "Create").click();
    await expect(reader.locator(".document-name")).toHaveText("Personal draft");
    await owner.goto(url);
    await expect(button(owner, "Open document: Personal draft")).toHaveCount(0);
    await button(owner, "Share folder: Studio").click();
    await owner.getByLabel("Invite by Gravitas username").fill("reader");
    await button(owner, "Invite").click();
    await expect(
      owner.getByLabel("Access for @reader:gravitas.cool"),
    ).toHaveValue("viewer");
    await button(owner, "Done").click();
    await expect(
      button(owner, "Open folder: Studio").locator(".shared-badge"),
    ).toBeVisible();
    await owner.screenshot({ path: "test-results/sharing-home.png" });
    await button(reader, "Open workspace").click();
    await expect(button(reader, "Open folder: Studio")).toHaveCount(0);
    await shared(reader).click();
    await expect(button(reader, "Open document: Welcome")).toBeVisible({
      timeout: 12000,
    });
    await reader.screenshot({ path: "test-results/sharing-mobile.png" });
    await button(reader, "Open document: Welcome").click();
    await expect(reader.getByText("View only", { exact: true })).toBeVisible();
    await expect(
      reader.getByLabel("Document text", { exact: true }),
    ).toHaveAttribute("contenteditable", "false");
    await expect(button(reader, "Add block from map")).toHaveCount(0);
    await expect(
      reader.locator(".office-block.is-active .block-title"),
    ).not.toBeEditable();
    await button(owner, "Open folder: Studio").click();
    await button(owner, "Share document: Welcome").click();
    const role = owner.getByLabel("Access for @reader:gravitas.cool");
    await expect(role).toHaveValue("");
    await role.selectOption("editor");
    await expect(role).toHaveValue("editor");
    await expect(button(reader, "Add block from map")).toBeVisible({
      timeout: 12000,
    });
    await reader
      .getByLabel("Document text", { exact: true })
      .fill("Written by an invited editor");
    await expect(reader.getByText("All changes saved")).toBeVisible();
    await owner.getByLabel("Public link access").selectOption("viewer");
    const link = owner.getByLabel("Share link", { exact: true });
    await expect(link).toHaveValue(/&link=[a-f0-9]{48}$/);
    const publicURL = await link.inputValue();
    await owner.screenshot({ path: "test-results/sharing-dialog.png" });
    await visitor.goto(url);
    await shared(visitor).click();
    await expect(button(visitor, "Open document: Welcome")).toHaveCount(0);
    await guest.goto(publicURL);
    await expect(
      guest.getByLabel("Document text", { exact: true }),
    ).toContainText("Written by an invited editor");
    await expect(guest.getByText("View only", { exact: true })).toBeVisible();
    await expect(button(guest, "Share")).toHaveCount(0);
    await visitor.route(
      "**/api/links/open",
      (route) => route.fulfill({ status: 503, json: { error: "Try again" } }),
      { times: 1 },
    );
    await visitor.goto(publicURL);
    await button(visitor, "Retry").click();
    await expect(visitor.getByText("View only", { exact: true })).toBeVisible();
    expect(visitor.url()).not.toContain("link=");
    await button(owner, "Done").click();
    await button(owner, "Share document: Welcome").click();
    await expect(
      owner.getByRole("region", { name: "Signed-in link visitors" }),
    ).toContainText("@visitor:gravitas.cool");
    await visitor.goto(url);
    await shared(visitor).click();
    await expect(button(visitor, "Open document: Welcome")).toBeVisible();
    await owner.getByLabel("Public link access").selectOption("none");
    await expect(guest.getByText(/link is no longer available/)).toBeVisible({
      timeout: 12000,
    });
    await expect(button(visitor, "Open document: Welcome")).toHaveCount(0, {
      timeout: 12000,
    });
    await role.selectOption("none");
    await expect(reader.getByText("Document unavailable")).toBeVisible({
      timeout: 12000,
    });
    await button(reader, "Go Home").click();
    await expect(button(reader, "Open document: Personal draft")).toBeVisible();
    await expect(button(reader, "Open document: Welcome")).toHaveCount(0);
  } finally {
    await Promise.all(
      [owner, reader, visitor, guest].map((page) => page.close()),
    );
  }
});

test("Gravitas sign-in resumes a public document and attributes the open only to the verified account", async ({
  browser,
}) => {
  const owner = await open(browser, "owner");
  const visitor = await open(browser);
  const stale = await open(browser);
  try {
    await owner.goto(url);
    await button(owner, "New document").click();
    await owner.getByLabel("Name", { exact: true }).fill("Link attribution");
    await button(owner, "Create").click();
    await button(owner, "Share").click();
    await owner.getByLabel("Public link access").selectOption("viewer");
    const link = owner.getByLabel("Share link", { exact: true });
    await expect(link).toHaveValue(/&link=[a-f0-9]{48}$/);
    const publicURL = await link.inputValue();
    const token = publicURL.split("&link=")[1];
    const history = owner.getByRole("region", {
      name: "Signed-in link visitors",
    });
    // Simulate the shared hint and the two possible returns from IAM. All
    // session validation, permissions and sharing data use the Go fixture.
    for (const page of [stale, visitor]) {
      const starts: string[] = [];
      await page.route("**/auth/gravitas/config", (route) =>
        route.fulfill({
          json: {
            enabled: true,
            autoSignIn: true,
            defaultDomain: "gravitas.cool",
          },
        }),
      );
      await page.route("**/auth/gravitas/start?*", async (route) => {
        starts.push(route.request().url());
        const next = new URL(starts[0]).searchParams.get("next")!;
        if (page === visitor) {
          await page
            .context()
            .addCookies([{ name: "fixture", value: "visitor", url }]);
        }
        await route.fulfill({
          status: 303,
          headers: {
            Location: page === visitor ? next : "/?auto=off" + next.slice(1),
          },
        });
      });
      await page.goto(publicURL);
      await expect(page.getByText("View only", { exact: true })).toBeVisible();
      expect(starts).toHaveLength(1);
      expect(starts[0]).not.toContain(token);
      expect(new URL(starts[0]).searchParams.get("prompt")).toBe("none");
      if (page === stale) {
        await page.getByRole("button", { name: "Account menu: Viewing as a guest" }).click();
        await expect(page.getByRole("button", { name: "Sign in to save to Shared with Me" })).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(button(page, "Share")).toHaveCount(0);
      } else {
        await expect(page.getByRole("button", { name: /Account menu:/ })).toHaveAttribute(
          "title", "@visitor:gravitas.cool",
        );
        expect(page.url()).not.toContain("link=");
        await button(page, "Share").click();
        await expect(page.getByText("Signed-in link visitors")).toHaveCount(0);
        await button(page, "Done").click();
        await button(page, "Open workspace").click();
        await shared(page).click();
        await expect(
          button(page, "Open document: Link attribution"),
        ).toBeVisible();
      }
      await button(owner, "Done").click();
      await button(owner, "Share").click();
      await expect(owner.getByLabel("Public link access")).toHaveValue(
        "viewer",
      );
      if (page === stale) await expect(history).toHaveCount(0);
      else {
        await expect(history.getByText("@visitor:gravitas.cool")).toBeVisible();
        await expect(history.locator("time")).toHaveCount(1);
        await expect(
          owner.getByLabel("Access for @visitor:gravitas.cool"),
        ).toHaveCount(0);
      }
    }
    await owner.screenshot({ path: "test-results/link-visitors.png" });
  } finally {
    await Promise.all([owner, visitor, stale].map((page) => page.close()));
  }
});
