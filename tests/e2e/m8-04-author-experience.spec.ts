import { openAuthorCommand } from './author-shell-navigation.js';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';
import type { WorldforgeBridge } from '@worldforge/contracts';

const temporaryDirectories: string[] = [];
const root = process.cwd();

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
    temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true })),
  );
});

test('快速开始只填写作品名称并直接进入正文', async () => {
  const userDataPath = await mkdtemp(path.join(tmpdir(), 'worldforge-m8-04-quick-create-'));
  temporaryDirectories.push(userDataPath);
  const createParent = path.join(userDataPath, 'works');
  await mkdir(createParent, { recursive: true });
  const application = await launch(userDataPath, createParent);

  try {
    const page = await application.firstWindow();
    await page.waitForFunction(() => document.body.dataset.rendererReady === 'true');

    await page.locator('[data-create-project]').click();
    const dialog = page.locator('[data-create-project-dialog]');
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('[data-project-name]')).toBeVisible();
    await expect(dialog.locator('[data-project-channel]')).toHaveCount(0);
    await expect(dialog.locator('[data-project-initial-structure]')).toHaveCount(0);
    await expect(dialog.locator('[data-complete-story-fields]')).toHaveCount(0);
    await expect(dialog.locator('select[name="creativePath"]')).toHaveCount(0);
    await expect(dialog.locator('[data-confirm-create-project]')).toHaveText('选择位置并创建作品');

    await dialog.locator('[data-project-name]').fill('快速开始作品');
    await dialog.locator('[data-confirm-create-project]').click();

    await expect(page.locator('body')).toHaveAttribute('data-project-state', 'open');
    await expect(page.locator('[data-writing-workbench]')).toBeVisible();
    await expect(page.locator('[data-draft-workspace]')).toBeVisible();
  } finally {
    await closeGracefully(application);
  }
});

test('写作辅助精准跳转场景节拍并恢复来源位置与焦点', async () => {
  test.setTimeout(90_000);
  const userDataPath = await mkdtemp(path.join(tmpdir(), 'worldforge-m8-04-navigation-'));
  temporaryDirectories.push(userDataPath);
  const createParent = path.join(userDataPath, 'works');
  await mkdir(createParent, { recursive: true });
  const application = await launch(userDataPath, createParent);

  try {
    const page = await application.firstWindow();
    await page.waitForFunction(() => document.body.dataset.rendererReady === 'true');
    await page.locator('[data-create-project]').click();
    await page.locator('[data-project-name]').fill('精准返回验证');
    await page.locator('[data-confirm-create-project]').click();
    await expect(page.locator('[data-writing-workbench]')).toBeVisible();

    const beatId = await page.evaluate(async () => {
      const bridge = (globalThis as unknown as { readonly worldforge: WorldforgeBridge })
        .worldforge;
      const active = await bridge.project.getActive();
      if (!active.ok || !active.data) throw new Error('PROJECT_MISSING');
      const structure = await bridge.planning.listStructure(active.data.projectId);
      if (!structure.ok) throw new Error('STRUCTURE_MISSING');
      const chapter = structure.data.volumes[0]?.chapters[0];
      if (!chapter) throw new Error('CHAPTER_MISSING');
      const created = await bridge.planning.createSceneBeat({
        projectId: active.data.projectId,
        chapterId: chapter.id,
        plotNodeId: null,
        title: '雨夜发现反证',
        goal: '让主角发现证词矛盾',
        coreConflict: '证词与现场不符',
        expectedResult: '主角决定继续追查',
        beatType: 'turn',
        wordTargetPercent: 30,
        required: true,
        characterIds: [],
        locationIds: [],
      });
      if (!created.ok) throw new Error('SCENE_BEAT_CREATE_FAILED');
      const beat = created.data.beats.find((item) => item.title === '雨夜发现反证');
      if (!beat) throw new Error('SCENE_BEAT_MISSING');
      return beat.id;
    });

    await page.locator('[data-writing-assistance] button', { hasText: '刷新' }).click();
    const sourceButton = page.locator(
      `[data-author-return-key="writing-assistance:scene-beat:${beatId}"]`,
    );
    await expect(sourceButton).toBeVisible();
    await page.locator('.react-main').evaluate((element) => {
      element.scrollTop = 320;
    });
    // At a medium-width window the context panel may sit below the manuscript.
    // Record the actual position from which the author can activate the scene link.
    await sourceButton.scrollIntoViewIfNeeded();
    const measureSource = () =>
      sourceButton.evaluate((element) => {
        const container = element.closest<HTMLElement>('.react-main');
        if (!container) throw new Error('SOURCE_SCROLL_CONTAINER_MISSING');
        const scrollTop = Math.round(container.scrollTop);
        const viewportTop = Math.round(
          element.getBoundingClientRect().top - container.getBoundingClientRect().top,
        );
        return {
          scrollTop,
          viewportTop,
          documentTop: viewportTop + scrollTop,
          maxScrollTop: Math.max(0, Math.round(container.scrollHeight - container.clientHeight)),
        };
      });
    const original = await measureSource();
    await sourceButton.click();

    await expect(page.locator(`[data-scene-beat-navigation="${beatId}"]`)).toContainText(
      '雨夜发现反证',
    );
    await page.locator('[data-navigation-return] button').click();
    await expect(page.locator('[data-writing-workbench]')).toBeVisible();
    await expect(sourceButton).toBeFocused();
    // An automatically repaired search index can remove its status banner
    // between routes. A changed layout must preserve the exact relative target
    // position; when layout is unchanged the old exact scrollTop still applies.
    await expect
      .poll(async () => {
        const returned = await measureSource();
        const requested = original.scrollTop + returned.documentTop - original.documentTop;
        const expected = Math.max(0, Math.min(returned.maxScrollTop, requested));
        return {
          scrollDelta: returned.scrollTop - expected,
          viewportDelta: returned.viewportTop - (original.viewportTop + requested - expected),
        };
      })
      .toEqual({ scrollDelta: 0, viewportDelta: 0 });
    const returned = await measureSource();
    await test.info().attach('author-return-geometry', {
      body: JSON.stringify({
        original,
        returned,
        layoutDelta: returned.documentTop - original.documentTop,
      }),
      contentType: 'application/json',
    });
  } finally {
    await closeGracefully(application);
  }
});

test('普通模式从已保存稿拆书，核对证据并重开报告', async () => {
  test.setTimeout(90000);
  const userDataPath = await mkdtemp(path.join(tmpdir(), 'worldforge-study-'));
  temporaryDirectories.push(userDataPath);
  const folder = path.join(userDataPath, 'works');
  await mkdir(folder);
  const app = await launch(userDataPath, folder);
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => document.body.dataset.rendererReady === 'true');
    await page.locator('[data-create-project]').click();
    await page.locator('[data-project-name]').fill('研究与写作隔离');
    await page.locator('[data-confirm-create-project]').click();
    const editor = page.locator('[data-draft-content]');
    await editor.click();
    const passage = '窗前的灯亮了，她却决定留在河岸。';
    await page.keyboard.insertText(passage);
    await expect(editor).toContainText(passage);
    await expect(page.locator('[data-draft-state]')).toContainText('自动保存完成', {
      timeout: 15000,
    });
    await openAuthorCommand(page, 'route.research', '研究资料');
    const open = page.getByRole('button', { name: '创作研究', exact: true });
    await open.click();
    const dialog = page.getByRole('dialog', { name: '创作研究' });
    const click = async (name: string) => dialog.getByRole('button', { name, exact: true }).click();
    await expect(dialog.getByRole('button', { name: '扫榜中心' })).toHaveCount(0);
    await click('保存本书快照');
    await click('预览起章');
    await expect(dialog).toContainText(passage);
    await click('开始或续跑');
    await expect(dialog).toContainText('拆书与市场报告 · 1 份');
    await click('返回资料');
    await open.click();
    await click('研究报告');
    const report = dialog.locator('summary').filter({ hasText: '本地统计' }).first();
    await report.click();
    await dialog
      .getByRole('button', { name: '核对「' + passage + '」' })
      .first()
      .click();
    await expect(dialog).toContainText('【' + passage + '】');
    await click('返回资料');
  } finally {
    await closeGracefully(app);
  }
});
