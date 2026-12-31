import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';

import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';

import { openPrimaryNavigation } from './author-shell-navigation.js';
import { assertAccessibleSurface } from './accessibility-audit.js';

const root = process.cwd();
const temporaryDirectories: string[] = [];

async function launch(userDataPath: string, createParent: string): Promise<ElectronApplication> {
  const args: string[] = [];
  if (process.getuid?.() === 0) args.push('--no-sandbox');
  args.push(path.join(root, 'apps/desktop/main'));
  return electron.launch({
    args,
    env: {
      ...process.env,
      WORLDFORGE_E2E: '1',
      WORLDFORGE_E2E_USER_DATA: userDataPath,
      WORLDFORGE_E2E_CREATE_PARENT: createParent,
    },
  });
}

async function closeGracefully(application: ElectronApplication): Promise<void> {
  const closed = application.waitForEvent('close');
  await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
  await closed;
}

test.afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

test('统一工作台无障碍覆盖首页、弹窗焦点、写作及护眼与高对比模式', async () => {
  test.setTimeout(240_000);
  const userDataPath = await mkdtemp(path.join(tmpdir(), 'worldforge-accessibility-'));
  temporaryDirectories.push(userDataPath);
  const createParent = path.join(userDataPath, 'works');
  await mkdir(createParent, { recursive: true });
  const application = await launch(userDataPath, createParent);

  try {
    const page = await application.firstWindow();
    await page.waitForFunction(() => document.body.dataset.rendererReady === 'true');

    await assertAccessibleSurface(page, 'home');

    const createTrigger = page.locator('[data-create-project]');
    await createTrigger.click();
    const dialog = page.locator('[data-create-project-dialog] [role="dialog"]');
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute('aria-modal', 'true');
    await expect(dialog).toHaveAccessibleName(/\S/u);
    await expect(dialog.locator(':focus')).toHaveCount(1);
    await assertAccessibleSurface(page, 'create-project-dialog');

    for (let index = 0; index < 12; index += 1) {
      await page.keyboard.press('Tab');
      expect(
        await dialog.evaluate((element) => element.contains(document.activeElement)),
        `create-project-dialog: Tab step ${index + 1} must stay inside modal`,
      ).toBe(true);
    }

    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(createTrigger).toBeFocused();

    await createTrigger.click();
    await page.locator('[data-project-name]').fill('Phase 3无障碍验收');
    await page.locator('[data-confirm-create-project]').click();
    const writingWorkbench = page.locator('[data-writing-workbench]');
    await expect(writingWorkbench).toBeVisible();
    await assertAccessibleSurface(page, 'writing-workspace');

    for (const variant of ['eye-care', 'high-contrast'] as const) {
      await openPrimaryNavigation(page, 'settings');
      await expect(page.locator('[data-settings-dialog]')).toBeVisible();
      await page.locator('[data-settings-navigation="appearance"]').click();
      await expect(page.locator('[data-theme-id]')).toHaveCount(0);
      await page.locator(`[data-study-theme="${variant}"]`).click();
      await page.locator('input[data-theme-seal-text="true"]').fill('落笔生花');
      await page.locator('[data-reduce-motion]').check();
      await page.locator('[data-save-appearance]').click();
      await expect(page.locator('body')).toHaveAttribute('data-motion-preference', 'reduced');
      await expect(page.locator('body')).toHaveAttribute('data-theme', 'theme-a');
      await expect(page.locator('body')).toHaveAttribute('data-visual-theme-variant', variant);
      const art = page.locator('[data-react-shell] > .study-backdrop');
      if (variant === 'high-contrast') await expect(art).toBeHidden();
      else await expect(art).toBeVisible();
      await assertAccessibleSurface(page, `workbench-${variant}-settings`);
      const transitionDuration = await page
        .locator('[data-close-settings]')
        .evaluate((element) => Number.parseFloat(getComputedStyle(element).transitionDuration));
      expect(transitionDuration).toBeLessThan(0.001);

      await page.locator('[data-close-settings]').click();
      await expect(writingWorkbench).toBeVisible();
      if (variant === 'high-contrast') await expect(art).toBeHidden();
      else await expect(art).toBeVisible();
      await assertAccessibleSurface(page, `workbench-${variant}-writing`);
    }
  } finally {
    await closeGracefully(application);
  }
});
