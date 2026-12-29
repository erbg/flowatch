// SPDX-License-Identifier: Apache-2.0

/**
 * E2E — a failed engine version check on the filter screens (Story 40.7 AC 3).
 *
 * Only GET /management/engine is replaced, via `page.route`, because a healthy
 * engine never fails it (same approach as version-drift-banner.spec.ts). Every
 * list query reaches the real engine. No engine data is created.
 */

import { expect, type Page, test } from "@playwright/test";

const ENGINE_ROUTE = "**/flowable-rest/service/management/engine**";
const failVersionCheck = (page: Page) =>
  page.route(ENGINE_ROUTE, (route) =>
    route.fulfill({ status: 503, contentType: "text/plain", body: "version check down" }),
  );

test.describe("failed engine version check", () => {
  test("the sort-reset toast reports the failed check, not the status", async ({ page }) => {
    await failVersionCheck(page);
    await page.goto("/instances?sort=businessKey");
    await page.getByTestId("filters-toggle").click();
    await page.getByTestId("filter-businessKey").fill("e2e-no-such-key");
    await page.getByTestId("filter-businessKey").press("Enter");
    await expect(
      page.getByText(
        "Cannot sort by Business key. The engine version could not be checked: version check down",
      ),
    ).toBeVisible();
  });

  test("Refresh re-enables the panel once the check succeeds", async ({ page }) => {
    await failVersionCheck(page);
    await page.goto("/tasks");
    await page.getByTestId("filters-toggle").click();
    await expect(page.getByTestId("filters-result-count")).toContainText(/\d+ results?/);
    const taskId = page.getByTestId("filter-taskId");
    await expect(taskId).toBeDisabled();
    await page.unroute(ENGINE_ROUTE);
    await page.getByRole("button", { name: "Refresh" }).click();
    await expect(taskId).toBeEnabled();
  });
});
