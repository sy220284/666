import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';

import { openAuthorCommand, openPrimaryNavigation } from './author-shell-navigation.js';

const temporaryDirectories: string[] = [];
const sidebar = [
  ['home', '工作台', '[data-react-home]'],
  ['projects', '创作项目', '[data-reference-projects]'],
  ['agents', 'AI Agent', '[data-reference-agent-page]'],
  ['skills', '技能中心', '.reference-skills-page'],
  ['materials', '素材库', '[data-reference-assets-page="materials"]'],
  ['knowledge', '知识库', '[data-reference-assets-page="knowledge"]'],
  ['tasks', '任务队列', '[data-reference-tasks-page]'],
  ['settings', '设置', '[data-settings-dialog]'],
] as const;

async function launch(): Promise<ElectronApplication> {
  const userDataPath = await mkdtemp(path.join(tmpdir(), 'worldforge-reference-shell-'));
  temporaryDirectories.push(userDataPath);
  const createParent = path.join(userDataPath, 'works');
  await mkdir(createParent, { recursive: true });
  const args = process.getuid?.() === 0 ? ['--no-sandbox'] : [];
  args.push(path.join(process.cwd(), 'apps/desktop/main'));
  const application = await electron.launch({
    args,
    env: {
      ...process.env,
      WORLDFORGE_E2E: '1',
      WORLDFORGE_E2E_USER_DATA: userDataPath,
      WORLDFORGE_E2E_CREATE_PARENT: createParent,
    },
  });
  await application.firstWindow();
  await application.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    if (!window) throw new Error('REFERENCE_SHELL_WINDOW_MISSING');
    if (window.isMaximized()) window.unmaximize();
    window.webContents.setZoomFactor(1);
    window.setContentSize(1672, 941, false);
  });
  return application;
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

test('参考侧栏八个入口逐一进入真实页面，未创建作品时保留可操作空态', async () => {
  const application = await launch();
  try {
    const page = await application.firstWindow();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.waitForFunction(() => document.body.dataset.rendererReady === 'true');
    await expect(page.locator('[data-primary-navigation]')).toHaveText(
      sidebar.map(([, label]) => label),
    );
    await expect(page.locator('[data-secondary-navigation]')).toHaveCount(0);
    await expect(page.locator('[data-task-attention]')).toHaveCount(0);
    await expect(page.locator('[data-open-task-queue]')).toHaveAccessibleName(
      '任务队列，0 项进行中',
    );
    await expect
      .poll(async () => (await page.locator('.react-primary-nav').boundingBox())?.width)
      .toBe(175);
    await expect(page.locator('.react-top-bar')).toHaveCSS('position', 'absolute');
    await expect(page.locator('[data-react-project-context]')).toHaveCount(0);
    for (const [id, label, surface] of sidebar) {
      await openPrimaryNavigation(page, id);
      await expect(page.locator('[data-react-shell]')).toHaveAttribute('data-shell-route', id);
      await expect(page.locator(surface), `${label}必须渲染真实页面`).toBeVisible();
      const selected = page.locator('[data-primary-navigation][aria-current="page"]');
      await expect(selected).toHaveCount(1);
      await expect(selected).toHaveAttribute('data-primary-navigation', id);
    }
    await openPrimaryNavigation(page, 'home');
    const avatar = page.locator('.reference-creator-avatar img');
    await expect(avatar).toHaveAttribute('src', './assets/worldforge-reference-avatar.webp');
    await expect
      .poll(() =>
        avatar.evaluate(
          (node) => node instanceof HTMLImageElement && node.complete && node.naturalWidth > 0,
        ),
      )
      .toBe(true);
    await page.getByLabel('创作者菜单', { exact: true }).click();
    await expect(page.locator('.reference-creator-popover')).toContainText('本地创作者');
    await expect(page.locator('.reference-creator-popover')).not.toContainText('登录');
    await page.keyboard.press('Escape');
    await expect(page.getByLabel('创作者菜单', { exact: true })).toBeFocused();
    await expect(page.locator('.reference-creator-popover')).toBeHidden();
    await page.locator('[data-open-task-queue]').click();
    const queue = page.locator('[data-reference-tasks-page]');
    await expect(queue).toBeVisible();
    const taskSearch = queue.getByRole('searchbox', { name: '搜索任务' });
    await taskSearch.fill('没有匹配的任务');
    await expect(queue.getByText('未找到匹配任务', { exact: true })).toBeVisible();
    await queue.getByRole('button', { name: '清除筛选', exact: true }).click();
    await expect(taskSearch).toHaveValue('');
    await expect(taskSearch).toBeFocused();
    await expect(queue.getByText('未找到匹配任务', { exact: true })).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await closeGracefully(application);
  }
});

test('参考导航保留创作深入口，正文跨项目页与知识页往返后不丢失', async () => {
  const application = await launch();
  try {
    const page = await application.firstWindow();
    await page.waitForFunction(() => document.body.dataset.rendererReady === 'true');
    await page.locator('[data-create-project]').click();
    await page.locator('[data-project-name]').fill('参考入口回归');
    await page.locator('[data-confirm-create-project]').click();
    const workbench = page.locator('section[data-writing-workbench]');
    const writingHeader = workbench.locator(':scope > header.writing-heading');
    await expect(workbench).toBeVisible();
    await workbench.locator('[data-chapter-title="第一章"] [data-open-chapter]').click();
    const editor = workbench.locator('[data-draft-content]');
    const text = '窗外秋叶落下，写下的这一段必须保留。';
    await editor.click();
    await page.keyboard.type(text);
    await openPrimaryNavigation(page, 'projects');
    await expect(page.locator('[data-reference-projects]')).toContainText('参考入口回归');
    const workspace = page.locator('[data-project-workspace]');
    await page.getByLabel('搜索作品', { exact: true }).fill('没有匹配的作品');
    await expect(page.locator('[data-reference-project-card]')).toHaveCount(0);
    await expect(workspace).toContainText('参考入口回归');
    for (const [label, panel, surface, tabLabel] of [
      ['历史版本', 'versions', '[data-version-dialog]', '历史版本'],
      ['建议稿', 'candidates', '[data-candidate-preview-dialog]', '智能助手'],
    ] as const) {
      await workspace.getByRole('button', { name: label, exact: true }).click();
      await expect(workbench).toHaveAttribute('data-writing-panel', panel);
      await expect(writingHeader).toHaveAttribute('data-writing-panel', panel);
      await expect(workbench.locator(surface)).toBeVisible();
      await expect(
        writingHeader.getByRole('button', { name: tabLabel, exact: true }),
      ).toHaveAttribute('aria-current', 'page');
      await openPrimaryNavigation(page, 'projects');
      await workspace.getByRole('button', { name: '继续写作', exact: true }).click();
      await expect(workbench).toHaveAttribute('data-writing-panel', 'editor');
      await expect(writingHeader).toHaveAttribute('data-writing-panel', 'editor');
      await expect(
        writingHeader.getByRole('button', { name: '正文', exact: true }),
      ).toHaveAttribute('aria-current', 'page');
      await expect(editor).toContainText(text);
      await openPrimaryNavigation(page, 'projects');
    }
    await openPrimaryNavigation(page, 'knowledge');
    await expect(page.locator('[data-reference-assets-page="knowledge"]')).toBeVisible();
    await openAuthorCommand(page, 'navigation.writing', '正文写作');
    await expect(editor).toContainText(text);
    await openAuthorCommand(page, 'navigation.planning', '创作规划');
    await expect(page.locator('[data-planning-dialog]')).toBeVisible();
    await expect(page.locator('[data-primary-navigation="projects"]')).toHaveAttribute(
      'aria-current',
      'page',
    );
    await openAuthorCommand(page, 'navigation.writing', '正文写作');
    await expect(editor).toContainText(text);
    await expect(page.locator('[data-primary-navigation][aria-current="page"]')).toHaveCount(1);
  } finally {
    await closeGracefully(application);
  }
});
