import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { unzipSync, strFromU8 } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';

import { openAppRuntime } from '../../packages/core-service/src/app-runtime.js';
import { DraftService, draftContentHash } from '../../packages/core-service/src/draft.js';
import { ImportExportService } from '../../packages/core-service/src/import-export.js';
import { ProjectStructureService } from '../../packages/core-service/src/project-structure.js';
import { ProjectWorkspaceService } from '../../packages/core-service/src/project-workspace.js';
import { RecoveryService } from '../../packages/core-service/src/recovery.js';
import { VersionService } from '../../packages/core-service/src/version.js';

const temporaryDirectories: string[] = [];
const clock = { now: () => new Date('2026-07-17T04:00:00.000Z') };

async function harness(options: ConstructorParameters<typeof ImportExportService>[2] = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'worldforge-text-io-'));
  temporaryDirectories.push(root);
  const projectParent = path.join(root, 'projects');
  const importDirectory = path.join(root, 'imports');
  const exportDirectory = path.join(root, 'exports');
  await Promise.all([
    mkdir(projectParent, { recursive: true }),
    mkdir(importDirectory, { recursive: true }),
    mkdir(exportDirectory, { recursive: true }),
  ]);
  const appRuntime = await openAppRuntime({
    databasePath: path.join(root, 'app.sqlite'),
    migrationsDirectory: 'migrations/app',
    recoveryDirectory: path.join(root, 'app-recovery'),
    appVersion: '0.1.0',
    clock,
  });
  const workspace = new ProjectWorkspaceService({
    projectMigrationsDirectory: 'migrations/project',
    projectMigrationRecoveryDirectory: path.join(root, 'migration-recovery'),
    appVersion: '0.1.0',
    recentProjects: appRuntime.recentProjects,
    clock,
  });
  const recovery = new RecoveryService(workspace, {
    backupRootDirectory: path.join(root, 'operation-recovery'),
    clock,
  });
  const service = new ImportExportService(workspace, recovery, { clock, ...options });
  const structure = new ProjectStructureService(workspace, { clock });
  const versions = new VersionService(workspace, { clock });
  const project = await workspace.create(
    randomUUID(),
    { name: '导入导出项目', channel: '长篇', initialStructure: 'blank' },
    projectParent,
  );
  return {
    root,
    importDirectory,
    exportDirectory,
    appRuntime,
    workspace,
    recovery,
    service,
    structure,
    versions,
    project,
  };
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe('M1-09 TXT and Markdown import/export', () => {
  it('counts chapters without versions, flags later edits and rejects trashed selections', async () => {
    const value = await harness();
    const { projectId } = value.project;
    try {
      const file = path.join(value.importDirectory, '雾港来信.md');
      await writeFile(file, '# 第一章\n\n沈砚走进南城。\n\n# 第二章\n\n顾舟拆开了信。\n');
      const plan = await value.service.previewImport({ projectId }, file);
      const imported = await value.service.commitImport(randomUUID(), {
        projectId,
        planId: plan.planId,
        volumeTitle: '第一卷',
        chapters: plan.chapters,
      });
      for (const title of ['第三章', '第四章']) {
        await value.structure.createChapter(randomUUID(), {
          projectId,
          volumeId: imported.volumeId,
          title,
          placement: { kind: 'end' },
        });
      }
      const chapterId = imported.chapterIds[0]!;
      const versionId = imported.versionIds[0]!;
      await value.versions.setFinal(randomUUID(), { projectId, chapterId, versionId });
      const catalog = () => value.service.listExportVersions(projectId);
      expect(catalog().chapters.map((item) => item.state)).toEqual([
        'final',
        'draft',
        'empty',
        'empty',
      ]);
      const drafts = new DraftService(value.workspace, { clock });
      const draft = await drafts.open(randomUUID(), { projectId, chapterId });
      const block = draft.blocks[0]!;
      const expected = draftContentHash({ blockType: 'paragraph', content: '沈砚走进南城。' });
      expect(block.contentHash).toBe(expected);
      const baseline = value.versions.get({ projectId, chapterId, versionId });
      expect(baseline.blocks[0]!.contentHash).toBe(expected);
      const changed = await drafts.applyPatch(randomUUID(), {
        projectId,
        chapterId,
        draftId: draft.draftId,
        baseRevision: draft.revision,
        operations: [
          {
            type: 'update',
            logicalBlockId: block.logicalBlockId,
            expectedHash: block.contentHash!,
            content: '顾舟走进南城。',
          },
        ],
      });
      expect(catalog().chapters[0]?.state).toBe('revised');
      const input = {
        projectId,
        versionIds: [versionId],
        format: 'txt' as const,
        fileName: '定稿',
      };
      for (const format of ['txt', 'markdown', 'docx', 'epub'] as const) {
        const exported = await value.service.exportVersions(
          { ...input, format },
          value.exportDirectory,
        );
        expect(exported.versionIds).toEqual([versionId]);
        const bytes = await readFile(exported.filePath);
        let text: string;
        if (format === 'epub') {
          const files = unzipSync(bytes);
          expect(Object.keys(files).filter((name) => name.startsWith('chapter-'))).toEqual([
            'chapter-1.xhtml',
          ]);
          expect(strFromU8(files['nav.xhtml']!)).not.toContain('第二章');
          text = strFromU8(files['chapter-1.xhtml']!);
        } else if (format === 'docx') {
          text = strFromU8(unzipSync(bytes)['word/document.xml']!);
        } else {
          text = bytes.toString('utf8');
        }
        expect(text).toContain('第一章');
        expect(text).toContain('沈砚走进南城。');
        expect(text).not.toContain('顾舟走进南城。');
        expect(text).not.toContain('顾舟拆开了信。');
        expect(text).not.toMatch(/第[二三四]章/u);
      }
      await value.versions.restore(randomUUID(), {
        projectId,
        chapterId,
        versionId,
        expectedDraftId: changed.draftId,
        expectedRevision: changed.revision,
      });
      const restored = await drafts.open(randomUUID(), { projectId, chapterId });
      expect(restored.blocks[0]!.text).toBe('沈砚走进南城。');
      expect(restored.blocks[0]!.contentHash).toBe(expected);
      await value.structure.deleteChapter(randomUUID(), { projectId, chapterId });
      expect(catalog().chapters).toHaveLength(3);
      await expect(
        value.service.exportVersions({ ...input, fileName: '失效选择' }, value.exportDirectory),
      ).rejects.toMatchObject({ code: 'EXPORT_VERSION_REQUIRED' });
    } finally {
      await value.workspace.shutdown();
      await value.appRuntime.close();
    }
  });

  it('verifies legacy imports before opening and still rejects changed text', async () => {
    const value = await harness();
    const { projectId } = value.project;
    try {
      const file = path.join(value.importDirectory, '旧版.txt');
      await writeFile(file, '旧稿正文。');
      const plan = await value.service.previewImport({ projectId }, file);
      const imported = await value.service.commitImport(randomUUID(), {
        projectId,
        planId: plan.planId,
        volumeTitle: '旧版导入',
        chapters: plan.chapters,
      });
      const chapterId = imported.chapterIds[0]!;
      const draftId = imported.draftIds[0]!;
      const legacyHash = 'eb10ff2220c8f9e718202fa12d333157d781c814a56cbf932ef0aac77d500769';
      await value.workspace.writeProject(randomUUID(), projectId, (database) => {
        database
          .prepare('UPDATE draft_blocks SET content_hash = ? WHERE draft_id = ?')
          .run(legacyHash, draftId);
      });
      const drafts = new DraftService(value.workspace, { clock });
      const opened = await drafts.open(randomUUID(), { projectId, chapterId });
      expect(opened.blocks[0]!.contentHash).toBe(
        draftContentHash({ blockType: 'paragraph', content: '旧稿正文。' }),
      );
      await value.workspace.writeProject(randomUUID(), projectId, (database) => {
        const row = database
          .prepare('SELECT content_hash FROM draft_blocks WHERE draft_id = ?')
          .get(draftId);
        expect(row?.content_hash).toBe(legacyHash);
        const alter = database.prepare('UPDATE draft_blocks SET text = ? WHERE draft_id = ?');
        alter.run('篡改', draftId);
      });
      await expect(drafts.open(randomUUID(), { projectId, chapterId })).rejects.toMatchObject({
        code: 'DRAFT_INVARIANT_FAILED',
      });
    } finally {
      await value.workspace.shutdown();
      await value.appRuntime.close();
    }
  });

  it('previews without database writes, commits one atomic volume and exports selected immutable Versions', async () => {
    const value = await harness();
    try {
      const sourcePath = path.join(value.importDirectory, '旧稿.md');
      await writeFile(
        sourcePath,
        '# 第一章\n\n雨落旧站。\n\n## 夜谈\n\n“谁在那里？”\n\n---\n\n# 第二章\n\n天将破晓。\n',
        'utf8',
      );
      const before = value.structure.list(value.project.projectId);
      const plan = await value.service.previewImport(
        { projectId: value.project.projectId },
        sourcePath,
      );
      expect(plan.format).toBe('markdown');
      expect(plan.detectedEncoding).toBe('utf-8');
      expect(plan.chapters.map((chapter) => chapter.title)).toEqual(['第一章', '第二章']);
      expect(value.structure.list(value.project.projectId)).toEqual(before);
      expect(
        value.workspace.readProject(value.project.projectId, (database) =>
          Number(
            database.prepare('SELECT COUNT(*) AS count FROM backup_records').get()?.count ?? 0,
          ),
        ),
      ).toBe(0);

      const committed = await value.service.commitImport(randomUUID(), {
        projectId: value.project.projectId,
        planId: plan.planId,
        volumeTitle: '旧稿导入',
        chapters: plan.chapters,
      });
      expect(committed.importedChapterCount).toBe(2);
      expect(committed.versionIds).toHaveLength(2);
      expect(
        value.workspace.readProject(value.project.projectId, (database) => ({
          volumes: Number(
            database.prepare('SELECT COUNT(*) AS count FROM volumes').get()?.count ?? 0,
          ),
          chapters: Number(
            database.prepare('SELECT COUNT(*) AS count FROM chapters').get()?.count ?? 0,
          ),
          drafts: Number(
            database.prepare('SELECT COUNT(*) AS count FROM drafts').get()?.count ?? 0,
          ),
          versions: Number(
            database.prepare('SELECT COUNT(*) AS count FROM versions').get()?.count ?? 0,
          ),
          checkpoints: Number(
            database.prepare('SELECT COUNT(*) AS count FROM backup_records').get()?.count ?? 0,
          ),
        })),
      ).toEqual({ volumes: 1, chapters: 2, drafts: 2, versions: 2, checkpoints: 1 });

      const catalog = value.service.listExportVersions(value.project.projectId);
      expect(catalog.versions.map((version) => version.chapterTitle)).toEqual(['第一章', '第二章']);
      const exported = await value.service.exportVersions(
        {
          projectId: value.project.projectId,
          versionIds: catalog.versions.map((version) => version.versionId),
          format: 'markdown',
          fileName: '稳定稿',
        },
        value.exportDirectory,
      );
      const text = await readFile(exported.filePath, 'utf8');
      expect(text).toContain('# 第一章');
      expect(text).toContain('## 夜谈');
      expect(text).toContain('# 第二章');
      expect(exported.sha256).toMatch(/^[a-f0-9]{64}$/u);

      const archive = await value.service.exportVersions(
        {
          projectId: value.project.projectId,
          versionIds: catalog.versions.map((v) => v.versionId).reverse(),
          format: 'html',
          fileName: '夜谈 & 纸灯.epub',
        },
        value.exportDirectory,
      );
      expect(archive.fileName).toBe('夜谈 & 纸灯.html');
      const html = await readFile(archive.filePath, 'utf8');
      expect(html).toContain('夜谈 &amp; 纸灯');
      expect(html).toContain('href="#ch-1"');
      expect(html).toContain('id="ch-1"');
      expect(html.indexOf('第一章')).toBeLessThan(html.indexOf('第二章'));
      expect(html).toContain("default-src 'none'");
      expect(html).not.toContain('<script');
      expect(html).not.toContain(value.project.projectId);
      const epub = await value.service.exportVersions(
        {
          projectId: value.project.projectId,
          versionIds: catalog.versions.map((v) => v.versionId).reverse(),
          format: 'epub',
          fileName: '夜谈 & 纸灯',
        },
        value.exportDirectory,
      );
      expect(epub.fileName).toBe('夜谈 & 纸灯.epub');
      const bytes = await readFile(epub.filePath);
      expect(bytes.readUInt16LE(8)).toBe(0);
      expect(bytes.subarray(30, 38).toString()).toBe('mimetype');
      const book = unzipSync(bytes);
      expect(strFromU8(book.mimetype!)).toBe('application/epub+zip');
      expect(strFromU8(book['book.opf']!)).toContain('夜谈 &amp; 纸灯');
      expect(strFromU8(book['nav.xhtml']!)).toMatch(/第一章.*第二章/su);
      expect(strFromU8(book['chapter-1.xhtml']!)).toContain('雨落旧站。');
      expect(strFromU8(book['chapter-2.xhtml']!)).toContain('天将破晓。');
      const txtExport = await value.service.exportVersions(
        {
          projectId: value.project.projectId,
          versionIds: catalog.versions.map((version) => version.versionId),
          format: 'txt',
          fileName: '稳定稿往返',
        },
        value.exportDirectory,
      );
      const roundtrip = await value.service.previewImport(
        { projectId: value.project.projectId },
        txtExport.filePath,
      );
      expect(roundtrip.chapters.map((chapter) => chapter.title)).toEqual(['第一章', '第二章']);
      expect(roundtrip.chapters[0]?.blocks.map((block) => block.text).join('\n')).toContain(
        '雨落旧站。',
      );
      expect(roundtrip.chapters[1]?.blocks[0]?.text).toBe('天将破晓。');
      await expect(
        value.service.exportVersions(
          {
            projectId: value.project.projectId,
            versionIds: catalog.versions.map((version) => version.versionId),
            format: 'markdown',
            fileName: '稳定稿',
          },
          value.exportDirectory,
        ),
      ).rejects.toMatchObject({ code: 'EXPORT_TARGET_EXISTS' });
      expect(
        (await readdir(value.exportDirectory)).filter((name) => name.includes('.tmp-')),
      ).toEqual([]);
    } finally {
      await value.workspace.shutdown();
      await value.appRuntime.close();
    }
  });

  it('supports UTF-16 and GB18030 manual decoding and rejects stale plans or empty documents', async () => {
    const value = await harness();
    try {
      const utf16Path = path.join(value.importDirectory, 'utf16.txt');
      await writeFile(
        utf16Path,
        Buffer.concat([
          Buffer.from([0xff, 0xfe]),
          Buffer.from('=== 第一章 ===\n中文正文', 'utf16le'),
        ]),
      );
      const utf16Plan = await value.service.previewImport(
        { projectId: value.project.projectId },
        utf16Path,
      );
      expect(utf16Plan.detectedEncoding).toBe('utf-16le');
      expect(utf16Plan.chapters[0]?.blocks[0]?.text).toContain('中文正文');

      const gbPath = path.join(value.importDirectory, 'gb.txt');
      const gbBytes = Buffer.concat([
        Buffer.from('=== Chapter 1 ===\n', 'ascii'),
        Buffer.from([0xbe, 0xc9, 0xb8, 0xe5, 0xd5, 0xfd, 0xce, 0xc4]),
      ]);
      await writeFile(gbPath, gbBytes);
      const automatic = await value.service.previewImport(
        { projectId: value.project.projectId },
        gbPath,
      );
      expect(automatic.detectedEncoding).toBe('gb18030');
      expect(automatic.confidence).toBe('low');
      expect(automatic.warnings).toHaveLength(1);
      const manual = await value.service.previewImport(
        { projectId: value.project.projectId, encoding: 'gb18030' },
        gbPath,
      );
      expect(manual.confidence).toBe('high');
      expect(manual.chapters[0]?.blocks[0]?.text).toBe('旧稿正文');
      await writeFile(gbPath, '=== 第一章 ===\n文件已变化', 'utf8');
      await expect(
        value.service.commitImport(randomUUID(), {
          projectId: value.project.projectId,
          planId: manual.planId,
          volumeTitle: '失效计划',
          chapters: manual.chapters,
        }),
      ).rejects.toMatchObject({ code: 'IMPORT_PLAN_STALE' });

      const emptyPath = path.join(value.importDirectory, 'empty.txt');
      await writeFile(emptyPath, '', 'utf8');
      await expect(
        value.service.previewImport({ projectId: value.project.projectId }, emptyPath),
      ).rejects.toMatchObject({ code: 'IMPORT_CONTENT_EMPTY' });
    } finally {
      await value.workspace.shutdown();
      await value.appRuntime.close();
    }
  });

  it('keeps the checkpoint but rolls back every imported row after a fault inside the import transaction', async () => {
    const value = await harness({
      faultInjector: (stage) => {
        if (stage === 'during-import') throw new Error('injected import failure');
      },
    });
    try {
      const sourcePath = path.join(value.importDirectory, 'rollback.txt');
      await writeFile(sourcePath, '=== 第一章 ===\n事务正文', 'utf8');
      const plan = await value.service.previewImport(
        { projectId: value.project.projectId },
        sourcePath,
      );
      await expect(
        value.service.commitImport(randomUUID(), {
          projectId: value.project.projectId,
          planId: plan.planId,
          volumeTitle: '事务回滚',
          chapters: plan.chapters,
        }),
      ).rejects.toMatchObject({ code: 'IMPORT_COMMIT_FAILED' });
      expect(
        value.workspace.readProject(value.project.projectId, (database) => ({
          volumes: Number(
            database.prepare('SELECT COUNT(*) AS count FROM volumes').get()?.count ?? 0,
          ),
          chapters: Number(
            database.prepare('SELECT COUNT(*) AS count FROM chapters').get()?.count ?? 0,
          ),
          drafts: Number(
            database.prepare('SELECT COUNT(*) AS count FROM drafts').get()?.count ?? 0,
          ),
          versions: Number(
            database.prepare('SELECT COUNT(*) AS count FROM versions').get()?.count ?? 0,
          ),
          checkpoints: Number(
            database.prepare('SELECT COUNT(*) AS count FROM backup_records').get()?.count ?? 0,
          ),
        })),
      ).toEqual({ volumes: 0, chapters: 0, drafts: 0, versions: 0, checkpoints: 1 });
    } finally {
      await value.workspace.shutdown();
      await value.appRuntime.close();
    }
  });
});
