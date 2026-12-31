import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { _electron as electron, expect, test, type Page } from '@playwright/test';
import type { WorldforgeBridge } from '@worldforge/contracts';

import { clickProjectControl, openAuthorCommand } from './author-shell-navigation.js';

const scales = [
  { blockCount: 300, characters: 2_000 },
  { blockCount: 1_000, characters: 20_000 },
  { blockCount: 3_000, characters: 50_000 },
  { blockCount: 10_000, characters: 100_000 },
] as const;

function paragraphs(blockCount: number, characters: number): string[] {
  const base = Math.floor(characters / blockCount);
  const remainder = characters % blockCount;
  return Array.from({ length: blockCount }, (_, index) => {
    const width = base + (index < remainder ? 1 : 0);
    return (
      String(index + 1).padStart(5, '0') + '雨落长街灯火旧站'.repeat(Math.ceil(width / 8))
    ).slice(0, width);
  });
}

function percentile(samples: readonly number[], fraction: number): number {
  const sorted = [...samples].sort((left, right) => left - right);
  const result = sorted[Math.ceil(sorted.length * fraction) - 1];
  if (result === undefined) throw new Error('LONGFORM_EMPTY_MEASUREMENT');
  return result;
}

async function measuredInput(
  page: Page,
  value: string,
): Promise<{ paintMs: number; wallMs: number }> {
  const editor = page.locator('[data-draft-content]');
  await editor.evaluate((element) => {
    delete document.body.dataset.longformPaintMs;
    element.addEventListener(
      'beforeinput',
      (event) => {
        if (!event.isTrusted) return;
        const started = performance.now();
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            document.body.dataset.longformPaintMs = String(performance.now() - started);
          }),
        );
      },
      { capture: true, once: true },
    );
  });
  const started = performance.now();
  await page.keyboard.insertText(value);
  await expect(page.locator('body')).toHaveAttribute('data-longform-paint-ms', /\d/u);
  const wallMs = performance.now() - started;
  const paintMs = Number(await page.locator('body').getAttribute('data-longform-paint-ms'));
  expect(Number.isFinite(paintMs) && paintMs >= 0).toBe(true);
  return { paintMs, wallMs };
}

test('imports and edits long chapters with exact statistics, undo and durable reopen', async () => {
  test.setTimeout(420_000);
  const userData = await mkdtemp(path.join(tmpdir(), 'worldforge-long-chapter-'));
  const projectParent = path.join(userData, 'works');
  const importFile = path.join(userData, '长章验收.md');
  const cases = scales.map(({ blockCount, characters }) => ({
    blockCount,
    characters,
    title: `长章${blockCount}`,
    blocks: paragraphs(blockCount, characters),
  }));

  await mkdir(projectParent, { recursive: true });
  await writeFile(
    importFile,
    cases.map(({ title, blocks }) => `# ${title}\n\n${blocks.join('\n\n')}`).join('\n\n'),
    'utf8',
  );

  const args: string[] = [];
  if (process.getuid?.() === 0) args.push('--no-sandbox');
  args.push(path.join(process.cwd(), 'apps/desktop/main'));
  const application = await electron.launch({
    args,
    env: {
      ...process.env,
      WORLDFORGE_E2E: '1',
      WORLDFORGE_E2E_USER_DATA: userData,
      WORLDFORGE_E2E_CREATE_PARENT: projectParent,
      WORLDFORGE_E2E_IMPORT_FILE: importFile,
    },
  });

  try {
    const page = await application.firstWindow();
    await page.waitForFunction(() => document.body.dataset.rendererReady === 'true');
    await application.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      if (!window) throw new Error('LONGFORM_WINDOW_MISSING');
      window.webContents.setBackgroundThrottling(false);
      window.show();
      window.focus();
    });
    await page.bringToFront();

    await page.locator('[data-create-project]').click();
    await page.locator('[data-onboarding-dialog-entry="blank"]').click();
    await page.locator('[data-project-name]').fill('长篇性能验收');
    await page.locator('[data-project-channel]').fill('长篇');
    await page.locator('[data-confirm-create-project]').click();
    await expect(page.locator('body')).toHaveAttribute('data-project-state', 'open');

    await clickProjectControl(page, '[data-open-text-io]');
    await page.locator('[data-preview-import]').click();
    await expect(page.locator('[data-import-plan-chapter]')).toHaveCount(cases.length, {
      timeout: 60_000,
    });
    await page.locator('[data-commit-import]').click();
    await expect(page.locator('[data-text-io-status]')).toContainText('已导入 4 章', {
      timeout: 120_000,
    });
    await openAuthorCommand(page, 'navigation.writing', '正文写作');

    const editor = page.locator('[data-draft-content]');
    const blocks = editor.locator(':scope > [data-block-type]');
    const result = [];
    const expected = new Map<string, string[]>();
    for (const fixture of cases) {
      const started = performance.now();
      await page.locator(`[data-chapter-title="${fixture.title}"] [data-open-chapter]`).click();
      await expect(blocks).toHaveCount(fixture.blockCount, { timeout: 60_000 });
      await expect(page.locator('[data-draft-character-count]')).toHaveText(
        String(fixture.characters),
      );
      await expect(page.locator('[data-draft-text-count]')).toHaveText(String(fixture.characters));
      await expect(page.locator('[data-draft-paragraph-count]')).toHaveText(
        String(fixture.blockCount),
      );
      expect(await blocks.allTextContents()).toEqual(fixture.blocks);
      const openMs = performance.now() - started;

      await blocks.last().click();
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End');
      await expect
        .poll(() =>
          blocks.last().evaluate((element) => {
            const selection = element.ownerDocument.getSelection();
            if (
              !selection?.isCollapsed ||
              !selection.focusNode ||
              !element.contains(selection.focusNode)
            )
              return null;
            const prefix = document.createRange();
            prefix.setStart(element, 0);
            prefix.setEnd(selection.focusNode, selection.focusOffset);
            return prefix.toString();
          }),
        )
        .toBe(fixture.blocks.at(-1));
      const samples: { paintMs: number; wallMs: number }[] = [];
      for (let index = 0; index < 8; index += 1) samples.push(await measuredInput(page, '新'));
      const firstSaveStarted = performance.now();
      const finalBlocks = [...fixture.blocks];
      finalBlocks[finalBlocks.length - 1] += '新'.repeat(samples.length);
      await expect(blocks.last()).toHaveText(finalBlocks.at(-1)!);
      await expect(page.locator('[data-draft-character-count]')).toHaveText(
        String(fixture.characters + samples.length),
      );
      await expect(page.locator('[data-draft-state]')).toHaveText('自动保存完成', {
        timeout: 60_000,
      });

      const firstSaveWaitMs = performance.now() - firstSaveStarted;

      // A real clipboard paste followed by the user's undo shortcut preserves the saved text.
      await application.evaluate(({ clipboard }) => clipboard.writeText('续写'));
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+v' : 'Control+v');
      await expect(blocks.last()).toHaveText(finalBlocks.at(-1)! + '续写');
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
      await expect(blocks.last()).toHaveText(finalBlocks.at(-1)!);
      await expect(page.locator('[data-draft-character-count]')).toHaveText(
        String(fixture.characters + samples.length),
      );

      if (fixture.blockCount === 3_000) {
        // Verify the composition guard; native Windows IME is tested by its own workflow.
        await editor.dispatchEvent('compositionstart', { data: 'yu' });
        await expect(page.locator('[data-draft-state]')).toContainText('输入法组合中');
        await editor.dispatchEvent('compositionend', { data: '' });
        await page.keyboard.insertText('雨');
        finalBlocks[finalBlocks.length - 1] += '雨';
        await expect(blocks.last()).toHaveText(finalBlocks.at(-1)!);
      }
      const savedAt = performance.now();
      await expect(page.locator('[data-draft-state]')).toHaveText('自动保存完成', {
        timeout: 60_000,
      });
      const saveWaitMs = performance.now() - savedAt;
      expected.set(fixture.title, finalBlocks);
      result.push({
        blocks: fixture.blockCount,
        initialCharacters: fixture.characters,
        samples: samples.length,
        openMs,
        paintP50Ms: percentile(
          samples.map((sample) => sample.paintMs),
          0.5,
        ),
        paintP95Ms: percentile(
          samples.map((sample) => sample.paintMs),
          0.95,
        ),
        wallP50Ms: percentile(
          samples.map((sample) => sample.wallMs),
          0.5,
        ),
        wallP95Ms: percentile(
          samples.map((sample) => sample.wallMs),
          0.95,
        ),
        firstSaveWaitMs,
        saveWaitMs,
      });
    }
    // Read persisted authoritative rows, not just a renderer snapshot.
    const persisted = await page.evaluate(async () => {
      const bridge = (globalThis as unknown as { readonly worldforge: WorldforgeBridge })
        .worldforge;
      const active = await bridge.project.getActive();
      if (!active.ok || !active.data) throw new Error('LONGFORM_PROJECT_MISSING');
      const projectId = active.data.projectId;
      const structure = await bridge.planning.listStructure(projectId);
      if (!structure.ok) throw new Error(structure.error.code);
      const result = [];
      for (const volume of structure.data.volumes) {
        for (const chapter of volume.chapters) {
          const draft = await bridge.draft.open({ projectId, chapterId: chapter.id });
          if (!draft.ok) throw new Error(draft.error.code);
          result.push({
            title: chapter.title,
            blocks: draft.data.blocks.map((block) => block.text),
          });
        }
      }
      return result;
    });
    for (const fixture of cases) {
      expect(persisted.find((chapter) => chapter.title === fixture.title)?.blocks).toEqual(
        expected.get(fixture.title),
      );
    }
    // Rapid switching must settle on the final requested chapter, and reopen its exact text.
    await page.evaluate(
      ({ first, last }) => {
        document
          .querySelector<HTMLButtonElement>(`[data-chapter-title="${first}"] [data-open-chapter]`)
          ?.click();
        document
          .querySelector<HTMLButtonElement>(`[data-chapter-title="${last}"] [data-open-chapter]`)
          ?.click();
      },
      { first: cases[0]!.title, last: cases[1]!.title },
    );
    await expect(page.locator(`[data-chapter-title="${cases[1]!.title}"]`)).toHaveClass(
      /is-selected/u,
    );
    await expect(blocks).toHaveCount(cases[1]!.blockCount);
    expect(await blocks.allTextContents()).toEqual(expected.get(cases[1]!.title));
    const output = process.env.WORLDFORGE_E2E_OUTPUT_DIR ?? 'test-results/electron';
    await mkdir(output, { recursive: true });
    await writeFile(
      path.join(output, 'long-chapter-performance.json'),
      `${JSON.stringify({ schemaVersion: 1, cases: result }, null, 2)}\n`,
      'utf8',
    );
  } finally {
    await application.close();
    await rm(userData, { recursive: true, force: true });
  }
});
