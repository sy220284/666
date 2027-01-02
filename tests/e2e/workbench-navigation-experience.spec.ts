import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';

import { assertAccessibleSurface, assertStudyBackdrop } from './accessibility-audit.js';
import { captureAcceptanceScreenshot } from './acceptance-screenshot.js';
import { clickProjectControl, openPrimaryNavigation } from './author-shell-navigation.js';

const root = process.cwd();
const temporaryDirectories: string[] = [];
const draftText = '秋灯亮起，沈舟将未寄出的信收进书中。这段正文必须在切换工作台后原样保留。';

async function launch(): Promise<ElectronApplication> {
  const userDataPath = await mkdtemp(path.join(tmpdir(), 'worldforge-workbench-experience-'));
  temporaryDirectories.push(userDataPath);
  const createParent = path.join(userDataPath, 'works');
  await mkdir(createParent, { recursive: true });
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

async function setViewport(
  application: ElectronApplication,
  width: number,
  height: number,
  zoom = 1,
): Promise<void> {
  await application.evaluate(
    ({ BrowserWindow }, target) => {
      const window = BrowserWindow.getAllWindows()[0];
      if (!window) throw new Error('WORKBENCH_EXPERIENCE_WINDOW_MISSING');
      if (window.isMaximized()) window.unmaximize();
      window.setPosition(0, 0, false);
      window.setContentSize(target.width, target.height, false);
      window.webContents.setZoomFactor(target.zoom);
    },
    { width, height, zoom },
  );
}

async function createProject(page: Page, name: string): Promise<void> {
  await page.locator('[data-create-project]').click();
  await page.locator('[data-project-name]').fill(name);
  await page.locator('[data-confirm-create-project]').click();
  await expect(page.locator('[data-writing-workbench]')).toBeVisible();
  await expect(page.locator('body')).toHaveAttribute('data-project-state', 'open');
}

async function goHome(page: Page): Promise<void> {
  const toggle = page.getByRole('button', { name: '打开一级导航', exact: true });
  if (await toggle.isVisible()) {
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  }
  await page.locator('[data-primary-navigation="home"]').click();
  await expect(page.locator('[data-react-home]')).toBeVisible();
  await expect(page.locator('[data-primary-navigation][aria-current="page"]')).toHaveCount(1);
}

async function expectRecoverySection(page: Page): Promise<void> {
  const dataTools = page.locator('[data-recovery-dialog]');
  await expect(dataTools).toBeVisible();
  await expect(dataTools.getByRole('button', { name: '恢复中心', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(dataTools.locator('[data-text-io-dialog]')).toHaveCount(0);
  await expect(dataTools.locator('[data-create-checkpoint]')).toBeVisible();
}

async function expectNoPageOverflow(page: Page, label: string): Promise<void> {
  const dimensions = await page.evaluate(() => {
    const main = document.querySelector<HTMLElement>('.react-main');
    if (!main) throw new Error('WORKBENCH_EXPERIENCE_MAIN_MISSING');
    return {
      documentOverflow:
        Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) -
        window.innerWidth,
      mainOverflow: main.scrollWidth - main.clientWidth,
    };
  });
  expect(dimensions.documentOverflow, `${label}: 页面不得横向溢出`).toBeLessThanOrEqual(1);
  expect(dimensions.mainOverflow, `${label}: 主工作区不得横向溢出`).toBeLessThanOrEqual(1);
}

test.afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

test('新首页每个创作步骤和快捷入口进入真实页面，返回写作不丢正文', async () => {
  test.setTimeout(240_000);
  const application = await launch();
  try {
    const page = await application.firstWindow();
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await setViewport(application, 1672, 941);
    await page.waitForFunction(() => document.body.dataset.rendererReady === 'true');
    await expect(page.locator('[data-recent-empty]')).toBeVisible();
    await expect(page.locator('[data-recent-card]')).toHaveCount(0);
    await expect(page.locator('[data-primary-navigation]')).toHaveCount(8);
    await expect(page.locator('[data-primary-navigation]')).toHaveText([
      '工作台',
      '创作项目',
      'AI Agent',
      '技能中心',
      '素材库',
      '知识库',
      '任务队列',
      '设置',
    ]);
    await expect(page.locator('[data-home-quick-entry]')).toHaveCount(8);
    await expect(page.locator('[data-home-workflow]')).toHaveCount(5);
    for (const id of ['inspiration', 'planning', 'writing', 'review', 'delivery']) {
      await expect(page.locator(`[data-home-workflow="${id}"]`)).toBeDisabled();
    }
    const { art: heroArt, visible } = await assertStudyBackdrop(page, false);
    if (visible)
      expect(await heroArt.boundingBox()).toMatchObject({ x: 0, y: 0, width: 1672, height: 941 });
    await expect(heroArt).toHaveCSS('object-fit', 'cover');
    expect(await page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([1672, 941]);
    await expect
      .poll(() =>
        heroArt.evaluate(
          (element) =>
            element instanceof HTMLImageElement && element.complete && element.naturalWidth > 0,
        ),
      )
      .toBe(true);
    await assertAccessibleSurface(page, '首次首页');
    await captureAcceptanceScreenshot(page, 'ui-workbench', 'home-empty.png');
    // Create real isolated authors' projects rather than copying reference sample records into UI.
    for (const name of ['设定集验收', '海图世界验收']) {
      await createProject(page, name);
      await clickProjectControl(page, '[data-close-project]');
      await goHome(page);
    }
    await createProject(page, '秋日书房入口验收');

    const editor = page.locator('[data-draft-content]');
    await editor.click();
    await page.keyboard.insertText(draftText);
    await page.locator('[data-draft-more-actions] > summary').click();
    await page.locator('[data-save-draft]').click();
    await expect(page.locator('[data-draft-state]')).toHaveText('已手动保存');
    await page.locator('[data-draft-more-actions] > summary').click();
    await openPrimaryNavigation(page, 'projects');
    await expect(page.locator('[data-reference-project-card]')).toHaveCount(3);
    for (const [name, category] of [
      ['秋日书房入口验收', 'novel'],
      ['海图世界验收', 'world'],
      ['设定集验收', 'setting'],
    ] as const) {
      const select = page.getByLabel(`《${name}》分类`, { exact: true });
      await select.selectOption(category);
      await expect(select).toHaveValue(category);
      await expect(select).toBeEnabled();
    }
    await page.locator('.react-main').evaluate((main) => {
      main.scrollTop = main.scrollHeight;
    });
    await goHome(page);
    await expect(page.locator('[data-recent-card]')).toHaveCount(3);
    await page.locator('[data-home-project-filter="novel"]').click();
    await expect(page.locator('[data-recent-card]')).toHaveCount(1);
    await expect(page.locator('[data-recent-card]')).toContainText('秋日书房入口验收');
    await page.locator('[data-home-project-filter="all"]').click();
    await expect(page.locator('[data-recent-card]')).toHaveCount(3);
    await expectNoPageOverflow(page, '参考图原始尺寸');
    // Reference layout's physical content size, not a scaled mockup.
    await expect
      .poll(async () => await page.locator('.home-hero').boundingBox())
      .toMatchObject({ y: 0 });
    const boxes = await page.evaluate(() => {
      const get = (selector: string) => {
        const rect = document.querySelector(selector)?.getBoundingClientRect();
        if (!rect) throw new Error(`REFERENCE_GEOMETRY_MISSING:${selector}`);
        return {
          x: rect.x,
          y: rect.y,
          width: rect.width,
          height: rect.height,
          bottom: rect.bottom,
        };
      };
      return {
        side: get('.react-primary-nav'),
        hero: get('.home-hero'),
        workflow: get('.home-workflow'),
        recent: get('.home-reference-projects'),
        agents: get('.home-creative-tools'),
        quick: get('.home-quick-entries'),
      };
    });
    expect(boxes.side.width).toBeCloseTo(175, 0);
    expect(boxes.hero.height).toBeCloseTo(300, 0);
    expect(Math.abs(boxes.workflow.y - boxes.agents.y)).toBeLessThanOrEqual(2);
    expect(Math.abs(boxes.workflow.x - boxes.recent.x)).toBeLessThanOrEqual(2);
    expect(Math.abs(boxes.workflow.width - boxes.recent.width)).toBeLessThanOrEqual(2);
    expect(Math.abs(boxes.recent.bottom - boxes.agents.bottom)).toBeLessThanOrEqual(2);
    expect(boxes.quick.bottom).toBeLessThanOrEqual(941);
    await captureAcceptanceScreenshot(page, 'ui-workbench', 'home-project.png');
    await page.locator('[data-home-output-details]').click();
    const outputDialog = page.getByRole('dialog', { name: '本周创作' });
    await expect(outputDialog).toBeVisible();
    await expect(outputDialog).toContainText('手写净增');
    await expect(outputDialog).toContainText('AI 已采用');
    await expect(outputDialog).toContainText('本周定稿');
    await expect(outputDialog).toContainText('秋日书房入口验收');
    await outputDialog.locator('[data-home-output-close]').click();
    await expect(outputDialog).toBeHidden();
    await expect(page.locator('[data-home-output-details]')).toBeFocused();

    const workflow = [
      ['inspiration', '[data-reference-assets-page="inspiration"]', 'knowledge'],
      ['planning', '[data-planning-dialog]', 'projects'],
      // No provider is configured in this clean author fixture; generation must guide to settings.
      ['writing', '[data-provider-settings]', 'settings'],
      ['review', '[data-checks-workbench]', 'projects'],
      ['delivery', '[data-text-io-dialog]', 'projects'],
    ] as const;
    for (const [id, destination, primary] of workflow) {
      await goHome(page);
      const entry = page.locator(`[data-home-workflow="${id}"]`);
      await expect(entry).toBeEnabled();
      await entry.click();
      await expect(page.locator(destination)).toBeVisible();
      await expect(page.locator(`[data-primary-navigation="${primary}"]`)).toHaveAttribute(
        'aria-current',
        'page',
      );
      await expect(page.locator('[data-active-project-name]')).toHaveText('秋日书房入口验收');
      if (id === 'delivery') {
        await expect(
          page.locator('[data-recovery-dialog]').getByRole('button', {
            name: 'TXT / Markdown / DOCX / EPUB',
            exact: true,
          }),
        ).toHaveAttribute('aria-current', 'page');
      }
      await assertAccessibleSurface(page, `创作步骤-${id}`);
      await expectNoPageOverflow(page, `创作步骤-${id}`);
      await captureAcceptanceScreenshot(page, 'ui-workbench', `workflow-${id}.png`);
    }

    const quickEntries = [
      'inspiration',
      'settings-management',
      'characters',
      'scenes',
      'plot',
      'style',
      'style-transfer',
      'evaluation',
    ] as const;
    for (const id of quickEntries) {
      await goHome(page);
      await page.locator(`[data-home-quick-entry="${id}"]`).click();
      await expect(page.locator(`[data-reference-assets-page="${id}"]`)).toBeVisible();
      await expect(page.locator('[data-primary-navigation="knowledge"]')).toHaveAttribute(
        'aria-current',
        'page',
      );
      await expect(page.locator('[data-primary-navigation][aria-current="page"]')).toHaveCount(1);
      await assertAccessibleSurface(page, `快捷入口-${id}`);
      await expectNoPageOverflow(page, `快捷入口-${id}`);
      await captureAcceptanceScreenshot(page, 'ui-workbench', `shortcut-${id}.png`);
    }

    // The former top-level entries still reach their actual workflows via the home utility details.
    const shortcuts = [
      ['canon', '[data-canon-dialog]'],
      ['research', '[data-testid="research-workbench"]'],
      ['journal', '[data-testid="journal-workbench"]'],
      ['recovery', '[data-recovery-dialog]'],
    ] as const;
    for (const [id, destination] of shortcuts) {
      await goHome(page);
      const entry = page.locator(`[data-home-shortcut="${id}"]`);
      if (!(await entry.isVisible()))
        await entry.locator('xpath=ancestor::details[1]/summary').click();
      await entry.click();
      await expect(page.locator(destination)).toBeVisible();
      if (id === 'recovery') await expectRecoverySection(page);
      await captureAcceptanceScreenshot(page, 'ui-workbench', `tool-${id}.png`);
    }

    await goHome(page);
    await page.locator('[data-home-custom-workflow]').click();
    await expect(page.locator('[data-shell-route="workflow"]')).toBeVisible();
    await expect(page.locator('[data-reference-workflow-toggle]')).toHaveCount(5);
    const progress = page.getByRole('region', { name: '创作进度' });
    await expect(progress).toHaveAttribute('aria-busy', 'false');
    await expect(progress.getByLabel('流程章节')).toBeVisible();
    await expect(progress.locator('[data-workflow-stage-state]')).toHaveCount(5);
    await progress.locator('[data-workflow-refresh]').click();
    await expect(progress).toHaveAttribute('aria-busy', 'false');
    await expect(page.locator('[data-shell-route="workflow"]')).toBeVisible();
    await assertAccessibleSurface(page, '创作进度');
    await captureAcceptanceScreenshot(page, 'ui-workbench', 'custom-workflow.png');

    await goHome(page);
    await page.locator('[data-primary-navigation="agents"]').click();
    await expect(page.locator('[data-reference-agent-page]')).toBeVisible();
    await captureAcceptanceScreenshot(page, 'ui-workbench', 'agents.png');
    await page.locator('[data-primary-navigation="tasks"]').click();
    await expect(page.locator('[data-reference-tasks-page]')).toBeVisible();
    await captureAcceptanceScreenshot(page, 'ui-workbench', 'tasks.png');
    await page.locator('[data-primary-navigation="skills"]').click();
    try {
      await expect(page.locator('[data-shell-route="skills"]')).toBeVisible();
      await expect(page.locator('.reference-skills-page')).toBeVisible();
    } catch (error) {
      const diagnostic = await page.evaluate(() => ({
        route: document.querySelector('[data-react-shell]')?.getAttribute('data-shell-route'),
        error: document.querySelector('[data-react-error-boundary]')?.textContent,
        dialog: document.querySelector('[role="alertdialog"]')?.textContent,
        visibleText: document.body.innerText.slice(0, 900),
      }));
      await test.info().attach('skills-route-diagnostic', {
        body: JSON.stringify({ ...diagnostic, pageErrors }),
        contentType: 'application/json',
      });
      await captureAcceptanceScreenshot(page, 'ui-workbench', 'skills-route-failure.png');
      throw new Error(`技能中心入口失败：${JSON.stringify(diagnostic)}`, { cause: error });
    }
    await captureAcceptanceScreenshot(page, 'ui-workbench', 'skills.png');
    await page.locator('[data-primary-navigation="projects"]').click();
    await expect(page.locator('[data-reference-projects]')).toBeVisible();
    await captureAcceptanceScreenshot(page, 'ui-workbench', 'projects.png');
    await page.locator('[data-primary-navigation="materials"]').click();
    await expect(page.locator('[data-reference-assets-page="materials"]')).toBeVisible();
    await captureAcceptanceScreenshot(page, 'ui-workbench', 'materials.png');

    await goHome(page);
    const modelEntry = page.locator('[data-home-model-action]');
    if (!(await modelEntry.isVisible()))
      await modelEntry.locator('xpath=ancestor::details[1]/summary').click();
    await modelEntry.click();
    await expect(page.locator('[data-settings-dialog]')).toBeVisible();
    await expect(page.locator('[data-settings-navigation="providers"]')).toHaveAttribute(
      'aria-current',
      'page',
    );
    const providerSettings = page.locator('[data-provider-settings]');
    await expect(providerSettings).toBeVisible();
    for (const field of ['name', 'model', 'base-url']) {
      await expect(providerSettings.locator(`[data-provider-${field}]`)).toBeVisible();
    }
    await assertAccessibleSurface(page, '设置智能连接');
    await captureAcceptanceScreenshot(page, 'ui-workbench', 'settings.png');
    await goHome(page);
    await page.locator('[data-open-recent]').first().click();
    await expect(editor).toHaveText(draftText);
    await page.reload();
    await page.waitForFunction(() => document.body.dataset.rendererReady === 'true');
    await goHome(page);
    await page.locator('[data-open-recent]').first().click();
    await expect(editor).toHaveText(draftText);
    expect(pageErrors).toEqual([]);
    await closeGracefully(application);
  } catch (error) {
    // Preserve the actual assertion/renderer failure. A broken renderer may not acknowledge close.
    if (application.process().exitCode === null) application.process().kill();
    throw error;
  }
});

test('窄窗与150%缩放下可用键盘导航、关闭抽屉和搜索命令，不遮挡工作区', async () => {
  test.setTimeout(180_000);
  const application = await launch();
  try {
    const page = await application.firstWindow();
    await page.waitForFunction(() => document.body.dataset.rendererReady === 'true');
    await createProject(page, '窄窗键盘验收');
    await goHome(page);
    await setViewport(application, 720, 900);
    await expect(page.locator('body')).toHaveAttribute('data-layout-mode', 'compact');
    await expectNoPageOverflow(page, '720px首页');
    // Hovering must preserve the olive fill and the legible cream text.
    const firstStep = page.locator('[data-home-workflow="inspiration"]');
    await expect(firstStep).toBeEnabled();
    await page.mouse.move(1, 1);
    const idleFill = await firstStep.evaluate((node) => getComputedStyle(node).backgroundImage);
    expect(idleFill).toContain('linear-gradient');
    await firstStep.hover();
    await expect(firstStep).toHaveCSS('background-image', idleFill);
    await page.mouse.move(1, 1);

    await captureAcceptanceScreenshot(page, 'ui-workbench', 'home-compact.png');

    const navToggle = page.getByRole('button', { name: '打开一级导航', exact: true });
    const nav = page.getByRole('navigation', { name: '一级导航', exact: true });
    await expect(nav).toBeHidden();
    await navToggle.focus();
    await navToggle.press('Enter');
    await expect(navToggle).toHaveAttribute('aria-expanded', 'true');
    await expect(nav).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(nav).toBeHidden();
    await expect(navToggle).toBeFocused();

    await navToggle.press('Enter');
    await page.locator('[data-primary-navigation="home"]').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-react-home]')).toBeVisible();
    await page.locator('[data-open-recent]').first().focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-writing-workbench]')).toBeVisible();
    await expect(navToggle).toHaveAttribute('aria-expanded', 'false');
    await expect(nav).toBeHidden();
    await expectNoPageOverflow(page, '720px写作');

    // Native minimum width is 720 DIP. A real Chromium zoom tests a 600 CSS-pixel workspace.
    await setViewport(application, 900, 900, 1.5);
    await page.waitForFunction(() => window.innerWidth === 600);
    await expectNoPageOverflow(page, '150%缩放写作');
    const commandTrigger = page.locator('[data-open-command-palette]');
    await commandTrigger.focus();
    await commandTrigger.press('Enter');
    const palette = page.getByRole('dialog', { name: '搜索与命令', exact: true });
    await expect(palette).toBeVisible();
    const query = palette.getByRole('combobox', {
      name: '搜索章节、人物、设定、伏笔、版本或命令',
      exact: true,
    });
    await expect(query).toBeFocused();
    await expect(query).toHaveAttribute(
      'aria-controls',
      (await palette.getByRole('listbox').getAttribute('id')) ?? '',
    );
    for (let step = 0; step < 12; step += 1) {
      await page.keyboard.press('Tab');
      expect(
        await palette.evaluate((element) => element.contains(document.activeElement)),
        `搜索命令Tab第${step + 1}次`,
      ).toBe(true);
    }
    await page.keyboard.press('Escape');
    await expect(palette).toBeHidden();
    await expect(commandTrigger).toBeFocused();
    await commandTrigger.press('Enter');
    await query.fill('打开创作日志');
    await expect(palette.getByRole('option', { name: /打开创作日志/u })).toHaveCount(1);
    await palette.getByRole('button', { name: '关闭搜索与命令', exact: true }).focus();
    await page.keyboard.press('Enter');
    await expect(palette).toBeHidden();
    await expect(page.locator('[data-writing-workbench]')).toBeVisible();
    await expect(commandTrigger).toBeFocused();
    await commandTrigger.press('Enter');
    await query.fill('打开创作日志');
    await expect(palette.getByRole('option', { name: /打开创作日志/u })).toHaveCount(1);
    await query.press('Enter');
    await expect(palette).toBeHidden();
    await expect(page.locator('[data-testid="journal-workbench"]')).toBeVisible();
    await expectNoPageOverflow(page, '150%缩放创作日志');
    await assertAccessibleSurface(page, '150%缩放创作日志');
    await captureAcceptanceScreenshot(page, 'ui-workbench', 'journal-zoom150.png');
  } finally {
    await closeGracefully(application);
  }
});

async function setUiScale(page: Page, percent: 100 | 150): Promise<void> {
  await openPrimaryNavigation(page, 'settings');
  await page.locator('[data-settings-navigation="appearance"]').click();
  await page.locator('[data-ui-scale]').selectOption(String(percent));
  await page.locator('[data-save-appearance]').click();
  await expect(page.locator('[data-settings-status]')).toHaveText('显示设置已保存到应用数据库。');
  await page.locator('[data-close-settings]').click();
  await expect(page.locator('[data-react-home]')).toBeVisible();
}

async function readHomeTypography(page: Page) {
  return page.evaluate(() => {
    const read = (selector: string) => {
      const element = document.querySelector<HTMLElement>(selector);
      if (!element) throw new Error(`WORKBENCH_TYPOGRAPHY_MISSING:${selector}`);
      const style = getComputedStyle(element);
      return {
        fontSize: Number.parseFloat(style.fontSize),
        width: element.clientWidth,
        overflow: element.scrollWidth - element.clientWidth,
        text: element.textContent?.trim() ?? '',
      };
    };
    return {
      navigation: read('[data-primary-navigation="projects"] .react-primary-nav__copy strong'),
      subtitle: read('.home-hero__subtitle'),
    };
  });
}

async function expectWritingColumns(
  page: Page,
  outline: boolean,
  context: boolean,
  columns: 1 | 2 | 3,
  wide = false,
): Promise<void> {
  const grid = page.locator('.writing-grid');
  await expect(grid).toHaveAttribute('data-outline-visible', String(outline));
  await expect(grid).toHaveAttribute('data-context-visible', String(context));
  await expect(grid.locator(':scope > .structure-navigator')).toHaveCount(outline ? 1 : 0);
  await expect(grid.locator(':scope > [data-writing-assistance]')).toHaveCount(context ? 1 : 0);
  await expect(grid.locator('[data-draft-content]')).toBeVisible();
  if (outline) await expect(grid.locator(':scope > .structure-navigator')).toBeVisible();
  if (context) await expect(grid.locator(':scope > [data-writing-assistance]')).toBeVisible();

  const layout = await grid.evaluate((element) => {
    const bounds = (selector: string) => {
      const item = element.querySelector<HTMLElement>(selector);
      if (!item) return null;
      const { left, right, top, bottom, width } = item.getBoundingClientRect();
      return { left, right, top, bottom, width };
    };
    const workbench = element.closest<HTMLElement>('[data-writing-workbench]');
    if (!workbench) throw new Error('WORKBENCH_GRID_CONTAINER_MISSING');
    return {
      containerWidth: workbench.clientWidth,
      grid: element.getBoundingClientRect().width,
      columns: getComputedStyle(element).gridTemplateColumns.trim().split(/\s+/u).length,
      outline: bounds(':scope > .structure-navigator'),
      editor: bounds(':scope > .writing-editor-card'),
      assistance: bounds(':scope > [data-writing-assistance]'),
    };
  });
  const label = `写作区${layout.containerWidth}px,目录${outline},辅助${context}`;
  expect(layout.containerWidth, label).toBeGreaterThanOrEqual(821);
  if (wide) {
    expect(layout.containerWidth, label).toBeGreaterThanOrEqual(1312);
    expect(layout.containerWidth, label).toBeLessThanOrEqual(1680);
  } else {
    expect(layout.containerWidth, label).toBeLessThanOrEqual(1120);
  }
  expect(layout.columns, label).toBe(columns);
  expect(layout.editor, label).not.toBeNull();
  if (!layout.editor) throw new Error('WORKBENCH_GRID_EDITOR_MISSING');
  expect(layout.editor.width, label).toBeGreaterThan(300);
  if (layout.outline) {
    expect(layout.outline.right, label).toBeLessThanOrEqual(layout.editor.left + 1);
  } else if (!wide || !context) {
    expect(layout.editor.width, label).toBeCloseTo(layout.grid, 0);
  }
  if (layout.assistance) {
    if (wide) {
      expect(layout.assistance.left, label).toBeGreaterThanOrEqual(layout.editor.right - 1);
    } else {
      expect(layout.assistance.top, label).toBeGreaterThanOrEqual(layout.editor.bottom - 1);
      expect(layout.assistance.width, label).toBeCloseTo(layout.grid, 0);
    }
  }
  await expectNoPageOverflow(page, label);
}

test('实际界面缩放放大中文文字，中宽与宽屏写作区四种目录与辅助组合不挤压正文', async () => {
  test.setTimeout(180_000);
  const application = await launch();
  try {
    const page = await application.firstWindow();
    await setViewport(application, 1440, 1000);
    await page.waitForFunction(() => document.body.dataset.rendererReady === 'true');
    await expect(page.locator('[data-react-home]')).toBeVisible();
    const normal = await readHomeTypography(page);
    await setUiScale(page, 150);
    const enlarged = await readHomeTypography(page);
    for (const target of ['navigation', 'subtitle'] as const) {
      expect(normal[target].fontSize, target).toBeGreaterThanOrEqual(12);
      expect(enlarged[target].fontSize, target).toBeGreaterThanOrEqual(
        normal[target].fontSize * 1.35,
      );
      expect(enlarged[target].text, target).toBe(normal[target].text);
      expect(enlarged[target].text.length, target).toBeGreaterThan(0);
      expect(enlarged[target].width, target).toBeGreaterThan(0);
      expect(enlarged[target].overflow, target).toBeLessThanOrEqual(1);
    }
    await expectNoPageOverflow(page, '真实界面缩放150%首页');
    const homeLayout = await page.locator('.home-reference-grid').evaluate((grid) => {
      const main = grid.querySelector<HTMLElement>('.home-reference-main');
      const team = grid.querySelector<HTMLElement>('.home-creative-tools');
      if (!main || !team) throw new Error('WORKBENCH_HOME_LAYOUT_MISSING');
      const labels = Array.from(team.querySelectorAll<HTMLElement>('.home-agent-copy strong'));
      return {
        mainBottom: main.getBoundingClientRect().bottom,
        teamTop: team.getBoundingClientRect().top,
        teamWidth: team.getBoundingClientRect().width,
        mainWidth: main.getBoundingClientRect().width,
        roleWidths: labels.map((label) => label.getBoundingClientRect().width),
      };
    });
    expect(homeLayout.teamTop).toBeGreaterThanOrEqual(homeLayout.mainBottom - 1);
    expect(homeLayout.teamWidth).toBeCloseTo(homeLayout.mainWidth, 0);
    expect(homeLayout.roleWidths).toHaveLength(6);
    for (const width of homeLayout.roleWidths) expect(width).toBeGreaterThan(145);

    await captureAcceptanceScreenshot(page, 'ui-workbench', 'home-ui-scale150.png');

    await setUiScale(page, 100);
    await createProject(page, '写作区域组合验收');
    const editor = page.locator('[data-draft-content]');
    await editor.click();
    await page.keyboard.insertText(draftText);
    await page.locator('[data-draft-more-actions] > summary').click();
    await page.locator('[data-save-draft]').click();
    await expect(page.locator('[data-draft-state]')).toHaveText('已手动保存');
    await page.locator('[data-draft-more-actions] > summary').click();

    const outlineToggle = page.locator('[data-toggle-writing-outline]');
    const contextToggle = page.locator('[data-toggle-writing-context]');
    for (const viewportWidth of [1080, 1380, 2560]) {
      const wide = viewportWidth === 2560;
      await setViewport(application, viewportWidth, 1000);
      await page.waitForFunction((width) => window.innerWidth === width, viewportWidth);
      await expectWritingColumns(page, true, true, wide ? 3 : 2, wide);
      await outlineToggle.click();
      await expectWritingColumns(page, false, true, wide ? 2 : 1, wide);
      await contextToggle.click();
      await expectWritingColumns(page, false, false, 1, wide);
      await outlineToggle.click();
      await expectWritingColumns(page, true, false, 2, wide);
      await captureAcceptanceScreenshot(
        page,
        'ui-workbench',
        `writing-${viewportWidth}-outline-only.png`,
      );
      await contextToggle.click();
      await expectWritingColumns(page, true, true, wide ? 3 : 2, wide);
      await expect(editor).toHaveText(draftText);
    }
  } finally {
    await closeGracefully(application);
  }
});
