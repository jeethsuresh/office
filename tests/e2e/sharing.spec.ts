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
    await visitor.goto(publicURL);
    await expect(visitor.getByText("View only", { exact: true })).toBeVisible();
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
