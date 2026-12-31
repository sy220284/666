import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';

import { openPrimaryNavigation } from './author-shell-navigation.js';
import { capturePlanning, captureWriting, writeStudyChapter } from './author-study.js';

const root = process.cwd();
const temporaryDirectories: string[] = [];

const VIEWPORTS = [
  { id: 'baseline-qhd', tier: 'supported-minimum', width: 2560, height: 1440 },
  { id: 'laptop-qhd-plus', tier: 'mid-high-16-10', width: 2560, height: 1600 },
  { id: 'ultrawide-uwqhd', tier: 'mid-high-ultrawide', width: 3440, height: 1440 },
  { id: 'high-end-4k', tier: 'high-end', width: 3840, height: 2160 },
] as const;

type ViewportProfile = (typeof VIEWPORTS)[number];

type ScenarioEvidence = {
  viewport: ViewportProfile;
  assertions: string[];
  screenshot: string;
  passed: true;
};

function platformId(): 'linux' | 'windows' | 'macos' {
  if (process.platform === 'linux') return 'linux';
  if (process.platform === 'win32') return 'windows';
  if (process.platform === 'darwin') return 'macos';
  throw new Error(`PLATFORM_EXPERIENCE_UNSUPPORTED:${process.platform}`);
}

function evidenceDirectory(): string {
  return (
    process.env.WORLDFORGE_PLATFORM_EXPERIENCE_EVIDENCE_DIR ??
    path.join(root, 'test-results', 'platform-experience')
  );
}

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

async function setViewport(
  application: ElectronApplication,
  viewport: ViewportProfile,
): Promise<void> {
  await application.evaluate(({ BrowserWindow }, targetViewport) => {
    const window = BrowserWindow.getAllWindows()[0];
    if (!window) throw new Error('PLATFORM_EXPERIENCE_WINDOW_MISSING');
    if (window.isMaximized()) window.unmaximize();
    window.setPosition(0, 0, false);
    window.setContentSize(targetViewport.width, targetViewport.height, false);
  }, viewport);
}

async function closeGracefully(application: ElectronApplication): Promise<void> {
  const closed = application.waitForEvent('close');
  await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
  await closed;
}

async function captureStudyPages(page: Page, viewport: ViewportProfile) {
  await openPrimaryNavigation(page, 'settings');
  await page.locator('[data-settings-navigation="appearance"]').click();
  await page.locator('[data-study-theme="light"]').click();
  await expect(page.locator('[data-study-theme="light"]')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('[data-save-settings]').click();
  await expect(page.locator('body')).toHaveAttribute('data-visual-theme-variant', 'light');
  for (const id of [
    'settings',
    'projects',
    'agents',
    'skills',
    'tasks',
    'materials',
    'knowledge',
    'scenes',
  ]) {
    if (id === 'scenes') await page.locator('[data-reference-author-entry="scenes"]').click();
    else if (id !== 'settings') await openPrimaryNavigation(page, id);
    if (id === 'scenes' || id === 'knowledge' || id === 'materials')
      await expect(page.locator(`[data-reference-assets-page="${id}"]`)).toBeVisible();
    else await expect(page.locator('[data-react-shell]')).toHaveAttribute('data-shell-route', id);
    const banner = page.locator('[data-study-banner]');
    await expect(banner).toBeVisible();
    await page.evaluate(async () => {
      await document.fonts.ready;
      const images = ['worldforge-autumn-study.webp', 'study-roles.webp'].map((name) => {
        const img = new Image();
        img.src = './assets/' + name;
        return img.decode();
      });
      await Promise.all(images);
    });
    expect(await banner.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1);
    if (id === 'agents') await expect(page.locator('.reference-agent-emblem')).toHaveCount(6);
    if (id === 'tasks') {
      const search = page.getByRole('searchbox', { name: '搜索任务' });
      const controls = page.locator('.reference-task-filters');
      await expect(controls.locator('.study-count')).toHaveCount(5);
      await controls.getByRole('button', { name: /等待中/ }).click();
      await search.fill('无匹配任务-验收');
      await page.getByRole('button', { name: '清除筛选' }).click();
      await expect(search).toBeFocused();
      await expect(search).toHaveValue('');
      await expect(controls.getByRole('button', { name: /全部/ })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
    }
    if (id === 'materials' || id === 'knowledge') {
      await expect(page.locator('[data-reference-assets-page] h1')).toHaveCount(1);
    }
    if (id === 'settings') {
      const form = page.locator('form[data-settings-section="appearance"]');
      await expect(form).toBeVisible();
      expect(
        await form.evaluate((element) =>
          Math.abs(
            element.getBoundingClientRect().right -
              element.closest('.react-settings-layout')!.getBoundingClientRect().right,
          ),
        ),
      ).toBeLessThanOrEqual(2);
      const samples = page.locator('.study-sample');
      await expect(samples).toHaveCount(4);
      expect(
        await samples.evaluateAll(
          (nodes) => new Set(nodes.map((n) => getComputedStyle(n).backgroundColor)).size,
        ),
      ).toBe(4);
    }
    await captureScreenshot(page, viewport, `${id}-light`);
  }
}

async function captureScreenshot(
  page: Page,
  viewport: ViewportProfile,
  surface = 'workbench-dark',
) {
  const directory = path.join(evidenceDirectory(), 'screenshots', platformId());
  await mkdir(directory, { recursive: true });
  const filename = `${viewport.id}-${surface}.png`;
  const screenshotPath = path.join(directory, filename);
  await page.screenshot({
    path: screenshotPath,
    animations: 'disabled',
    fullPage: false,
    scale: 'device',
  });
  return path.posix.join('screenshots', platformId(), filename);
}

async function writeEvidence(scenarios: readonly ScenarioEvidence[]): Promise<void> {
  const platform = platformId();
  const directory = evidenceDirectory();
  await mkdir(directory, { recursive: true });
  await writeFile(
    path.join(directory, `${platform}.json`),
    `${JSON.stringify(
      {
        schemaVersion: 3,
        platform,
        arch: process.arch,
        scenarios,
        passed:
          scenarios.length === VIEWPORTS.length && scenarios.every((scenario) => scenario.passed),
      },
      null,
      2,
    )}\n`,
    'utf8',
  );
}

async function runScenario(viewport: ViewportProfile): Promise<ScenarioEvidence> {
  const userDataPath = await mkdtemp(path.join(tmpdir(), 'worldforge-platform-experience-'));
  temporaryDirectories.push(userDataPath);
  const createParent = path.join(userDataPath, 'works');
  await mkdir(createParent, { recursive: true });
  const application = await launch(userDataPath, createParent);
  const assertions: string[] = [];
  let closed = false;
  let page: Page | undefined;

  try {
    page = await application.firstWindow();
    await setViewport(application, viewport);
    await page.waitForFunction(
      (targetViewport) =>
        window.innerWidth === targetViewport.width && window.innerHeight === targetViewport.height,
      viewport,
    );
    await page.waitForFunction(() => document.body.dataset.rendererReady === 'true');
    assertions.push('renderer-ready');

    await page.locator('[data-create-project]').click();
    const dialog = page.locator('[data-create-project-dialog]');
    await expect(dialog).toBeVisible();
    await dialog.locator('[data-project-name]').fill('清河渡');
    await dialog.locator('[data-confirm-create-project]').click();
    await expect(page.locator('body')).toHaveAttribute('data-project-state', 'open');
    await expect(page.locator('[data-writing-workbench]')).toBeVisible();
    assertions.push('quick-create');

    await writeStudyChapter(page);
    await page.locator('[data-draft-more-actions] > summary').click();
    await page.locator('[data-save-draft]').click();
    await expect(page.locator('[data-draft-state]')).toHaveText('已手动保存');
    assertions.push('unicode-draft-save');

    const layout = await page.evaluate(() => ({
      overflow:
        Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) -
        window.innerWidth,
      width: window.innerWidth,
      height: window.innerHeight,
    }));
    expect(layout.width).toBe(viewport.width);
    expect(layout.height).toBe(viewport.height);
    expect(layout.overflow).toBeLessThanOrEqual(1);
    assertions.push('layout-no-horizontal-overflow');

    await openPrimaryNavigation(page, 'settings');
    await expect(page.locator('[data-settings-dialog]')).toBeVisible();
    await page.locator('[data-settings-navigation="appearance"]').click();
    await expect(page.locator('[data-theme-id]')).toHaveCount(0);
    await page.locator('[data-study-theme="dark"]').click();
    await page.locator('[data-save-settings]').click();
    await expect(page.locator('body')).toHaveAttribute('data-theme', 'theme-a');
    await expect(page.locator('body')).toHaveAttribute('data-visual-theme-variant', 'dark');
    await page.locator('[data-close-settings]').click();
    await expect(page.locator('[data-writing-workbench]')).toBeVisible();
    assertions.push('theme-roundtrip');

    const screenshot = await captureScreenshot(page, viewport);
    assertions.push('screenshot-captured');
    if (viewport.id === 'baseline-qhd') {
      const capture = (surface: string) => captureScreenshot(page!, viewport, surface);
      await captureWriting(page, capture);
      await captureStudyPages(page, viewport);
      await capturePlanning(page, capture);
      assertions.push('populated-author-workspace');
    }

    await closeGracefully(application);
    closed = true;
    assertions.push('graceful-close');
    return { viewport, assertions, screenshot, passed: true };
  } catch (error) {
    if (page) {
      const directory = path.join(evidenceDirectory(), 'failures', platformId());
      await mkdir(directory, { recursive: true });
      await Promise.allSettled([
        page.screenshot({
          path: path.join(directory, viewport.id + '.png'),
          animations: 'disabled',
          timeout: 5_000,
        }),
        page
          .locator('body')
          .innerText({ timeout: 5_000 })
          .then((body) =>
            writeFile(
              path.join(directory, viewport.id + '.json'),
              JSON.stringify({ viewport, assertions, body }, null, 2) + '\n',
              'utf8',
            ),
          ),
      ]);
    }
    throw error;
  } finally {
    if (!closed) await closeGracefully(application);
  }
}

test.afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

test('三平台主流至高端作者体验矩阵', async () => {
  test.setTimeout(480_000);
  const scenarios: ScenarioEvidence[] = [];
  for (const viewport of VIEWPORTS) scenarios.push(await runScenario(viewport));
  expect(scenarios).toHaveLength(VIEWPORTS.length);
  await writeEvidence(scenarios);
});
