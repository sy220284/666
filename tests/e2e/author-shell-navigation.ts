import { expect, type Locator, type Page } from '@playwright/test';

/** Exercise the visible reference sidebar, including the compact-screen drawer. */
export async function openPrimaryNavigation(page: Page, id: string): Promise<void> {
  const destination = page.locator(`[data-primary-navigation="${id}"]`);
  const toggle = page.locator('.react-nav-toggle');
  await expect
    .poll(async () => (await destination.isVisible()) || (await toggle.isVisible()))
    .toBe(true);
  if (!(await destination.isVisible())) {
    await toggle.click();
  }
  await expect(destination).toBeVisible();
  await destination.click();
}

/** Deep writing tools remain discoverable through the real search/command catalog. */
export async function openAuthorCommand(
  page: Page,
  commandId: string,
  query: string,
): Promise<void> {
  await page.locator('[data-open-command-palette]').click();
  const palette = page.locator('[data-command-palette]');
  await expect(palette).toBeVisible();
  await palette.getByRole('combobox').fill(query);
  await palette.locator(`[data-catalog-command-id="${commandId}"]`).click();
  await expect(palette).toBeHidden();
}

/** The project menu is compact on deep pages and inside the creator menu on the dashboard. */
export async function openProjectControls(page: Page): Promise<Locator> {
  const context = page.locator('[data-react-project-context]');
  if (!(await context.isVisible())) {
    const creatorMenu = page.locator('.reference-creator-menu');
    if ((await creatorMenu.getAttribute('open')) === null) {
      await creatorMenu.locator(':scope > summary').click();
    }
  }
  await expect(context).toBeVisible();
  if ((await context.getAttribute('open')) === null) {
    await context.locator(':scope > summary').click();
  }
  return context;
}

export async function clickProjectControl(page: Page, selector: string): Promise<void> {
  const context = await openProjectControls(page);
  await context.locator(selector).click();
}
