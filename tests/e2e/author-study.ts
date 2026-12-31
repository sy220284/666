import { expect, type Page } from '@playwright/test';
import type {
  CandidateCreateFixtureInput,
  CandidateDocument,
  CommandResult,
  WorldforgeBridge,
} from '@worldforge/contracts';

import { openAuthorCommand, openPrimaryNavigation } from './author-shell-navigation.js';

type Capture = (surface: string) => Promise<unknown>;
type StudyBridge = WorldforgeBridge & {
  candidate: {
    createFixture(input: CandidateCreateFixtureInput): Promise<CommandResult<CandidateDocument>>;
  };
};

const paragraphs = [
  '清河落雨，码头上的灯一盏盏熄了。林照把最后一张船票夹进账簿，听见有人在水下敲门。',
  '头两声很轻，像鱼撞了船底。第三声响起来的时候，柜台上的茶碗跳了一下，月亮碎在碗底。🌙',
  '“今晚没有渡船。”她隔着窗说。',
  '门外的人没有回答。一只湿透的信封从门缝里挤进来，封口盖着老渡口的印，朱砂还是鲜红的。',
  '老渡口已经淹了十七年。',
  '林照蹲下来，用裁纸刀挑开信封。里面只有一张回程票，背面用铅笔写着一行小字——“别让哥哥上岸。”',
  '落款是她自己的名字。她摸了摸末尾那一钩。小时候摔断了手腕，她写照字总要在最后一笔停一停。',
  '窗外传来一阵链条拖过石阶的声音。她把票收进袖口，吹灭台灯，等眼睛慢慢适应黑暗。',
  '河心亮起了一盏绿灯。一个穿旧雨衣的男人站在船头，手里握着两把伞。',
  '她记得那两把伞。母亲去世那年，哥哥说河对岸没有卖伞的地方，要带一把过去，留一把回来。',
  '“阿照。”男人抬起头，“今天几号？”',
  '她没有答。挂历上的日期还停在昨天，可窗玻璃的倒影里，已经翻到了明年。',
];

export async function writeStudyChapter(page: Page) {
  for (const title of ['第二章 旧渡口', '第三章 逆水行舟', '第四章 来年的信']) {
    await page.locator('[data-add-chapter]').first().click();
    const dialog = page.locator('[data-structure-dialog]');
    await dialog.locator('[data-structure-title]').fill(title);
    await dialog.locator('[data-save-structure]').click();
    await expect(page.locator(`[data-chapter-title="${title}"]`)).toBeVisible();
  }
  await page.locator('[data-open-chapter]').first().click();
  await expect(page.locator('.writing-heading h1')).toHaveText('第一章');
  const editor = page.locator('[data-draft-content]');
  await editor.click();
  for (const [index, paragraph] of paragraphs.entries()) {
    if (index) await page.keyboard.press('Enter');
    await page.keyboard.insertText(paragraph);
  }
  await expect(editor.locator('p')).toHaveCount(paragraphs.length);
  await expect(editor).toContainText('已经翻到了明年');
}

async function prepareSuggestion(page: Page) {
  await page.evaluate(async () => {
    const bridge = (globalThis as unknown as { worldforge: StudyBridge }).worldforge;
    const active = await bridge.project.getActive();
    if (!active.ok || !active.data) throw new Error('未打开测试作品');
    const { projectId } = active.data;
    const tree = await bridge.planning.listStructure(projectId);
    const chapter = tree.ok && tree.data.volumes[0]?.chapters[0];
    if (!chapter) throw new Error('找不到首章');
    const draft = await bridge.draft.open({ projectId, chapterId: chapter.id });
    if (!draft.ok) throw new Error('无法读取已保存稿');
    const result = await bridge.candidate.createFixture({
      projectId,
      chapterId: chapter.id,
      draftId: draft.data.draftId,
      baseDraftRevision: draft.data.revision,
      candidateType: 'rewrite',
      completeness: 'complete',
      title: '渡口来信 · 收紧开篇',
      blocks: draft.data.blocks.map((block) => ({
        logicalBlockId: block.logicalBlockId,
        blockType: block.blockType,
        text: block.text.replace('清河落雨', '雨落清河').replace('茶碗跳了一下', '茶碗一颤'),
        attributes: block.attributes,
        sourceBlockHash: block.contentHash,
      })),
    });
    if (!result.ok) throw new Error('未能建立测试建议稿');
  });
}

export async function captureWriting(page: Page, capture: Capture) {
  const editor = page.locator('[data-draft-content]');
  await expect(editor).toContainText('清河落雨');
  const manuscript = await editor.evaluate((node) => {
    const host = node.closest<HTMLElement>('.draft-editor-host');
    if (!host) throw new Error('AUTHOR_STUDY_EDITOR_HOST_MISSING');
    const hostStyle = getComputedStyle(host);
    return {
      requestedWidth: Number.parseFloat(getComputedStyle(node).getPropertyValue('--content-width')),
      width: node.clientWidth,
      availableWidth:
        host.clientWidth -
        Number.parseFloat(hostStyle.paddingLeft) -
        Number.parseFloat(hostStyle.paddingRight),
      overflow: node.scrollWidth - node.clientWidth,
    };
  });
  // The default normal preference is 760px; narrower panes must still fit without overflow.
  expect(manuscript.requestedWidth).toBe(760);
  expect(manuscript.width).toBeGreaterThan(300);
  expect(manuscript.width).toBeLessThanOrEqual(manuscript.requestedWidth);
  expect(Math.abs(manuscript.width - manuscript.availableWidth)).toBeLessThanOrEqual(1);
  expect(manuscript.overflow).toBeLessThanOrEqual(1);
  await page.locator('[data-toggle-focus-mode]').click();
  await expect(page.locator('[data-writing-assistance]')).toBeHidden();
  await expect(page.locator('.structure-navigator')).toBeHidden();
  await capture('focus-dark');
  await page.locator('[data-toggle-focus-mode]').click();
  await page.locator('[data-open-versions]').click();
  await page.locator('[data-version-title]').fill('清河渡 · 雨夜初稿');
  await page.locator('[data-confirm-version]').click();
  await expect(page.locator('[data-version-row]')).toHaveCount(1);
  await page.locator('[data-close-versions]').click();
  await editor.locator('p').first().click();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowLeft' : 'Home');
  await page.keyboard.insertText('子夜，');
  await page.locator('[data-draft-more-actions] > summary').click();
  await page.locator('[data-save-draft]').click();
  await expect(page.locator('[data-draft-state]')).toHaveText('已手动保存');
  await page.locator('[data-open-versions]').click();
  await page.locator('[data-version-action="compare"]').click();
  await expect(page.locator('[data-review-diff="version"] .review-counts')).toBeVisible();
  await page.locator('.paragraph-restore > summary').click();
  await page.locator('.paragraph-restore select').selectOption({ index: 1 });
  await expect(page.locator('.restore-preview')).toContainText('子夜');
  await capture('compare-dark');
  await page.locator('[data-close-versions]').click();
  await expect(editor).toContainText('子夜');
  await prepareSuggestion(page);
  await page.locator('[data-open-candidate-preview]').click();
  const studio = page.locator('[data-generation-studio]');
  await studio.locator('[data-generation-primary-actions] button').nth(1).click();
  await studio.locator('[data-generation-advanced-settings] > summary').click();
  await studio.locator('[data-chapter-generation-source]').selectOption('direct_chapter_goal');
  await studio.locator('[data-generation-chapter-goal]').fill('查明回程票的来源，保留日期的疑点。');
  await studio.locator('[data-generation-target-characters]').fill('3200');
  await expect(studio.locator('.generation-brief')).toContainText('3200');
  await studio.locator('header').first().scrollIntoViewIfNeeded();
  await capture('generation-dark');
  const diff = page.locator('[data-review-diff="candidate"]');
  await diff.locator('[data-review-changed-only]').check();
  await expect(diff).toContainText('雨落清河');
  await diff.scrollIntoViewIfNeeded();
  await capture('suggestion-dark');
  await page.getByRole('button', { name: '返回正文', exact: true }).click();
  await expect(editor).toContainText('清河落雨');
  await expect(editor).not.toContainText('雨落清河');
}

export async function capturePlanning(page: Page, capture: Capture) {
  await openAuthorCommand(page, 'navigation.planning', '创作规划');
  await page.locator('[data-planning-mode="professional"]').click();
  for (const [title, goal] of [
    ['第一卷 河中来客', '查明失踪渡船的去向'],
    ['第二卷 倒流的时间', '核实两个渡口的日期差'],
    ['第三卷 回程票', '回收信封上的朱砂印'],
  ] as const) {
    await page.locator('[data-create-root-plot-node]').click();
    const dialog = page.locator('[data-plot-node-dialog]');
    await dialog.locator('[name="nodeType"]').selectOption('volume');
    await dialog.locator('[name="title"]').fill(title);
    await dialog.locator('[name="goal"]').fill(goal);
    await dialog.locator('[data-save-plot-node]').click();
    await expect(dialog).toBeHidden();
  }
  const nodes = page.locator('[data-plot-node-id]');
  await expect(nodes).toHaveCount(3);
  await nodes.first().scrollIntoViewIfNeeded();
  await capture('outline-light');
  await openPrimaryNavigation(page, 'home');
  const canon = page.locator('[data-home-shortcut="canon"]');
  await expect(canon).toHaveCount(1);
  if (!(await canon.isVisible())) await canon.locator('xpath=ancestor::details[1]/summary').click();
  await canon.click();
  for (const [name, summary] of [
    ['林照', '清河渡口售票员，能认出十七年前自己的笔迹。'],
    ['林舟', '林照的哥哥。失踪十七年后，带着两把伞从河心归来。'],
  ] as const) {
    await page.locator('[data-new-entity]').click();
    const form = page.locator('[data-canon-entity-form]');
    await form.locator('[name="name"]').fill(name);
    await form.locator('[name="summary"]').fill(summary);
    await form.locator('[type="submit"]').click();
    await expect(page.locator('[data-canon-entity-mode]')).toContainText(name);
  }
  await expect(page.locator('[data-canon-read-error]')).toHaveCount(0);
  await capture('characters-light');
  // The project menu provides cross-workspace shortcuts; within canon, use its own tabs.
  const projectContext = page.locator('[data-react-project-context]');
  await expect(projectContext.locator('[data-open-continuity]')).toHaveCount(1);
  await expect(projectContext.locator('[data-open-narrative-planning]')).toHaveCount(1);
  const canonTabs = page.getByRole('navigation', { name: '设定工作台分区' });
  const continuityTab = canonTabs.getByRole('button', { name: '动态状态与时间线', exact: true });
  await continuityTab.click();
  await expect(continuityTab).toHaveAttribute('aria-current', 'page');
  const event = page.locator('[data-timeline-event-editor="new"]');
  await event.locator('[name="title"]').fill('旧渡船重现');
  await event.locator('[name="startValue"]').fill('子夜');
  await event.locator('[name="chapterId"]').selectOption({ label: '第一卷 / 第一章' });
  await expect(event.locator('[name="participantIds"] option')).toHaveCount(2);
  await event
    .locator('[name="participantIds"]')
    .selectOption([{ label: '林照' }, { label: '林舟' }]);
  await event.locator('[type="submit"]').click();
  await expect(page.locator('[data-continuity-relationship-editor]')).toContainText('事件已创建');
  await capture('continuity-light');
  const narrativeTab = canonTabs.getByRole('button', { name: '伏笔与弧光', exact: true });
  await narrativeTab.click();
  await expect(narrativeTab).toHaveAttribute('aria-current', 'page');
  const thread = page.locator('[data-narrative-relationship-editor] form').first();
  await thread.locator('[name="title"]').fill('未来的回程票');
  await thread.locator('[name="description"]').fill('信封上的朱砂印与停航前的最后一班船相同。');
  await thread.locator('[name="plantChapterIds"]').selectOption({ label: '第一卷 / 第一章' });
  await thread
    .locator('[name="revealByChapterId"]')
    .selectOption({ label: '第一卷 / 第四章 来年的信' });
  await thread.locator('[type="submit"]').click();
  await expect(page.locator('[data-narrative-relationship-editor]')).toContainText('伏笔已保存');
  const knowledgeTab = canonTabs.getByRole('button', { name: '故事知识', exact: true });
  await knowledgeTab.click();
  await expect(knowledgeTab).toHaveAttribute('aria-current', 'page');
  await page.locator('[data-story-knowledge-view="foreshadowing"]').click();
  const chapterScope = page.locator('[data-story-knowledge-chapter]');
  await expect(chapterScope).toBeVisible();
  await chapterScope.selectOption({ label: '第一卷 / 第一章' });
  await expect(page.locator('[data-story-foreshadowing-lane]')).toContainText('未来的回程票');
  await capture('foreshadowing-light');
}
