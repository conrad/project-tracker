import { expect, test, type Page } from "@playwright/test";

const card = (page: Page, name: string) =>
  page.getByRole("article").filter({ has: page.getByRole("heading", { name, exact: true }) });

test.beforeEach(async ({ page }) => {
  page.on("console", (message) => expect(message.type(), message.text()).not.toBe("error"));
  await page.goto("/");
  await page.getByRole("button", { name: "Sign in with GitHub" }).click();
  await expect(page.getByText("ann", { exact: true })).toBeVisible();
});

test("shows progress, and expands to the whole plan", async ({ page }) => {
  const project = card(page, "path-explorer");
  await expect(project.getByRole("img", { name: "1 done, 2 in review, 7 total" })).toBeVisible();
  await expect(project.getByRole("link", { name: "#3 M1-02: Path tree" })).toHaveAttribute(
    "href",
    "https://github.com/ann/path-explorer/pull/3",
  );
  await expect(project.getByText("Sample data")).toBeHidden();
  await project.getByText("Plan and commits").click();
  await expect(project.getByText("Blocked: waiting for access to the dataset")).toBeVisible();
});

test("lists factory runs that are waiting on the person", async ({ page }) => {
  const waiting = page.getByRole("region", { name: "Factory runs that need you" });
  await expect(waiting.getByRole("link", { name: "Conversion view" })).toHaveAttribute(
    "href",
    "https://github.com/ann/path-explorer/issues/9",
  );
  await expect(card(page, "path-explorer").getByText("Waiting on you")).toBeVisible();
});

test("pins a repo found by search, hides it and brings it back", async ({ page }) => {
  await page.getByRole("searchbox").fill("onebox");
  await page.getByRole("button", { name: "Search" }).click();
  await page.getByRole("button", { name: "Pin onebox" }).click();
  await expect(page.getByRole("article").first().getByRole("heading")).toHaveText("onebox");
  await page.getByRole("button", { name: "Hide onebox" }).click();
  await expect(card(page, "onebox")).toHaveCount(0);
  await page.getByText("older or hidden").click();
  await page.getByRole("button", { name: "Unhide onebox" }).click();
  await page.getByText("older or hidden").click();
  await expect(page.getByRole("button", { name: "Pin onebox" })).toBeVisible();
});

test("refreshes and signs out", async ({ page }) => {
  await page.getByRole("button", { name: "Refresh" }).click();
  await expect(card(page, "path-explorer")).toBeVisible();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("button", { name: "Sign in with GitHub" })).toBeVisible();
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Sign in with GitHub" })).toBeVisible();
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`fits a phone and a desktop in ${colorScheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await card(page, "path-explorer").getByText("Plan and commits").click();
    for (const width of [390, 1100]) {
      await page.setViewportSize({ width, height: 900 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow).toBeLessThanOrEqual(0);
      await page.screenshot({ path: `test-results/shots/${colorScheme}-${width}.png`, fullPage: true });
    }
  });
}
