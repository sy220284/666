import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';

import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import type { SearchToolsBridge, WorldforgeBridge } from '@worldforge/contracts';

import {
  loadVisualBaselineManifest,
  readPngDimensions,
  verifyVisualSnapshot,
  type VisualBaselineManifest,
} from './visual-regression-baseline.js';

const root = process.cwd();
const visualWorkspaceRoot = path.join(root, 'test-results', 'visual-regression-fixture');
const temporaryDirectories: string[] = [];

type ThemeVariant = 'light' | 'dark' | 'eye-care' | 'high-contrast';

interface VisualMismatch {
  readonly snapshotName: string;
  readonly sha256: string;
  readonly width: number;
  readonly height: number;
  readonly error: string;
}

async function launch(userDataPath: string, createParent: string): Promise<ElectronApplication> {
  // Pin rasterization for the reference capture, not for normal product E2E.
  // Skia runtime CPU/GPU paths can round anti-aliased edges differently.
  const args = ['--disable-gpu', '--disable-skia-runtime-opts', '--force-color-profile=srgb'];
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

async function setViewport(application: ElectronApplication): Promise<void> {
  await application.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    if (!window) throw new Error('VISUAL_REGRESSION_WINDOW_MISSING');
    if (window.isMaximized()) window.unmaximize();
    window.setPosition(0, 0, false);
    window.setContentSize(2560, 1440, false);
  });
}

async function waitForPaint(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
}

async function normalizeSnapshotState(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.scrollTo(0, 0);
    document.querySelectorAll<HTMLElement>('*').forEach((element) => {
      if (element.scrollTop !== 0) element.scrollTop = 0;
      if (element.scrollLeft !== 0) element.scrollLeft = 0;
    });
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });

  const workbench = page.locator('[data-writing-workbench]');
  const box = await workbench.boundingBox();
  if (!box) throw new Error('VISUAL_REGRESSION_WORKBENCH_MISSING');
  await page.mouse.move(box.x + box.width / 2, box.y + Math.min(180, box.height / 2));
  await waitForPaint(page);
}

async function captureStableScreenshot(page: Page): Promise<Buffer> {
  await normalizeSnapshotState(page);
  await expect(page.locator('.react-top-bar')).toBeVisible();
  await expect(page.locator('.react-brand')).toBeVisible();
  await expect(page.locator('[data-open-command-palette]')).toBeVisible();
  await expect(page.locator('[data-open-task-queue]')).toBeVisible();
  await expect(page.getByLabel('创作者菜单', { exact: true })).toBeVisible();
  await expect(page.locator('[data-open-settings]')).toBeVisible();

  let previous: Buffer | null = null;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await page.waitForTimeout(100);
    await waitForPaint(page);
    const image = await page.screenshot({
      animations: 'disabled',
      fullPage: false,
      scale: 'device',
    });
    if (previous?.equals(image)) return image;
    previous = image;
  }

  throw new Error('VISUAL_SNAPSHOT_DID_NOT_STABILIZE');
}

async function applyTheme(
  page: Page,
  variant: ThemeVariant,
  sealText: string | null = null,
): Promise<void> {
  await page.locator('[data-open-settings]').click();
  await expect(page.locator('[data-settings-dialog]')).toBeVisible();
  await page.locator('[data-settings-navigation="appearance"]').click();
  await expect(page.locator('[data-theme-id]')).toHaveCount(0);
  await page.locator(`[data-study-theme="${variant}"]`).click();
  if (sealText !== null) {
    await page.locator('input[data-theme-seal-text="true"]').fill(sealText);
  }
  await page.locator('[data-save-settings]').click();
  await expect(page.locator('[data-settings-status]')).toHaveText('显示设置已保存到应用数据库。');
  await expect(page.locator('body')).toHaveAttribute('data-visual-theme-variant', variant);
  await page.locator('[data-close-settings]').click();
  await expect(page.locator('[data-settings-dialog]')).toBeHidden();
  await expect(page.locator('[data-open-settings]')).toBeFocused();
  await expect(page.locator('[data-writing-workbench]')).toBeVisible();
  await expect(page.locator('.structure-chapter-title strong')).toBeVisible();
}

/** Capture the normal healthy workspace, not an arbitrary asynchronous indexing phase. */
async function expectHealthyIndex(page: Page): Promise<void> {
  await expect
    .poll(async () =>
      page.evaluate(async () => {
        const globals = globalThis as unknown as {
          readonly worldforge: WorldforgeBridge;
          readonly worldforgeSearchTools: SearchToolsBridge;
        };
        const active = await globals.worldforge.project.getActive();
        if (!active.ok || !active.data) return null;
        const state = await globals.worldforgeSearchTools.getIndexState({
          projectId: active.data.projectId,
        });
        return state.ok
          ? {
              status: state.data.status,
              pending: state.data.pendingCount,
              failed: state.data.failedCount,
            }
          : null;
      }),
    )
    .toEqual({ status: 'ready', pending: 0, failed: 0 });
  await expect(page.locator('.react-safety-banner')).toHaveCount(0);
}

async function expectBaseline(
  page: Page,
  manifest: VisualBaselineManifest,
  snapshotName: string,
): Promise<VisualMismatch | null> {
  const image = await captureStableScreenshot(page);
  // Preserve every observed frame for independent rerun verification, even when it matches.
  const outputRoot = process.env.WORLDFORGE_E2E_OUTPUT_DIR ?? 'test-results/electron';
  const outputDirectory = path.join(outputRoot, 'visual-regression');
  await mkdir(outputDirectory, { recursive: true });
  await writeFile(path.join(outputDirectory, `${snapshotName}.actual.png`), image);
  try {
    verifyVisualSnapshot(manifest, snapshotName, image);
    return null;
  } catch (error) {
    const dimensions = readPngDimensions(image);
    return {
      snapshotName,
      sha256: createHash('sha256').update(image).digest('hex'),
      width: dimensions.width,
      height: dimensions.height,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

async function assertNoVisualMismatches(mismatches: readonly VisualMismatch[]): Promise<void> {
  if (mismatches.length === 0) return;
  const outputRoot = process.env.WORLDFORGE_E2E_OUTPUT_DIR ?? 'test-results/electron';
  const outputDirectory = path.join(outputRoot, 'visual-regression');
  await mkdir(outputDirectory, { recursive: true });
  await writeFile(
    path.join(outputDirectory, 'actual-manifest.json'),
    `${JSON.stringify({ schemaVersion: 1, mismatches }, null, 2)}\n`,
    'utf8',
  );
  throw new Error(
    `Visual baseline mismatch (${mismatches.length}): ${mismatches.map((item) => item.snapshotName).join(', ')}`,
  );
}

test.afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
  await rm(visualWorkspaceRoot, { recursive: true, force: true });
});

if (process.platform === 'linux') {
  test('统一工作台 Linux 2560×1440四种显示模式精确视觉基线', async () => {
    test.setTimeout(180_000);
    const manifest = await loadVisualBaselineManifest(root);

    const userDataPath = await mkdtemp(path.join(tmpdir(), 'worldforge-visual-regression-'));
    temporaryDirectories.push(userDataPath);
    await rm(visualWorkspaceRoot, { recursive: true, force: true });
    const createParent = path.join(visualWorkspaceRoot, 'works');
    await mkdir(createParent, { recursive: true });
    const application = await launch(userDataPath, createParent);

    try {
      const page = await application.firstWindow();
      await setViewport(application);
      await page.waitForFunction(() => document.body.dataset.rendererReady === 'true');

      await page.locator('[data-create-project]').click();
      await page.locator('[data-project-name]').fill('M8-07中文体验验收');
      await page.locator('[data-confirm-create-project]').click();
      await expect(page.locator('[data-writing-workbench]')).toBeVisible();
      await expect(page.locator('body')).toHaveAttribute('data-author-mode', 'beginner');

      const editor = page.locator('[data-draft-content]');
      await editor.click();
      await page.keyboard.insertText('清河落雨，檐下灯火映着未写完的故事。');
      const moreActions = page.locator('[data-draft-more-actions]');
      await moreActions.locator(':scope > summary').click();
      await page.locator('[data-save-draft]').click();
      await expect(page.locator('[data-draft-state]')).toHaveText('已手动保存');
      await expect(page.locator('[data-draft-state]')).not.toContainText('保存序号');
      await moreActions.locator(':scope > summary').click();
      await expect(moreActions).not.toHaveAttribute('open', '');
      await expect(page.locator('.structure-chapter-title strong')).toBeVisible();

      const mismatches: VisualMismatch[] = [];
      const collect = async (snapshotName: string): Promise<void> => {
        const mismatch = await expectBaseline(page, manifest, snapshotName);
        if (mismatch) mismatches.push(mismatch);
      };

      const expectedSnapshots: string[] = [];
      for (const variant of ['light', 'dark', 'eye-care', 'high-contrast'] as const) {
        await applyTheme(page, variant, '落笔生花');
        await expectHealthyIndex(page);
        const snapshotName = `workbench-${variant}-2560x1440.png`;
        expectedSnapshots.push(snapshotName);
        await collect(snapshotName);
      }
      await assertNoVisualMismatches(mismatches);
      expect(manifest.baselines.map((entry) => entry.snapshotName).sort()).toEqual(
        expectedSnapshots.sort(),
      );
    } finally {
      await closeGracefully(application);
    }
  });
}
