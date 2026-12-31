import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { openAppRuntime, type AppRuntime } from '../../packages/core-service/src/app-runtime.js';
import { DraftService } from '../../packages/core-service/src/draft.js';
import { RecoveryService } from '../../packages/core-service/src/recovery.js';
import { CandidateService } from '../../packages/core-service/src/candidate.js';
import { createUtilityProjectServiceContainer } from '../../packages/core-service/src/utility-project-service-container.js';
import { EntityCanonService } from '../../packages/core-service/src/entity-canon.js';
import { ProjectStructureService } from '../../packages/core-service/src/project-structure.js';
import { ProjectWorkspaceService } from '../../packages/core-service/src/project-workspace.js';
import { ResearchService } from '../../packages/core-service/src/research-service.js';
import { SearchIndexService } from '../../packages/core-service/src/search-index.js';
import { SearchToolsService } from '../../packages/core-service/src/search/search-tools-service.js';
import { SearchIndexBackground } from '../../packages/core-service/src/search-index/search-index-background.js';
import { VersionService } from '../../packages/core-service/src/version.js';

const temporaryDirectories: string[] = [];
const clock = { now: () => new Date('2026-07-24T06:30:00.000Z') };

interface Harness {
  readonly parent: string;
  readonly appRuntime: AppRuntime;
  readonly workspace: ProjectWorkspaceService;
  readonly structure: ProjectStructureService;
  readonly drafts: DraftService;
  readonly versions: VersionService;
  readonly canon: EntityCanonService;
  readonly search: SearchIndexService;
}

async function createHarness(): Promise<Harness> {
  const root = await mkdtemp(path.join(tmpdir(), 'worldforge-search-index-'));
  temporaryDirectories.push(root);
  const parent = path.join(root, 'projects');
  await mkdir(parent, { recursive: true });
  const appRuntime = await openAppRuntime({
    databasePath: path.join(root, 'app.sqlite'),
    migrationsDirectory: 'migrations/app',
    recoveryDirectory: path.join(root, 'app-recovery'),
    appVersion: '0.1.0',
    clock,
  });
  const workspace = new ProjectWorkspaceService({
    projectMigrationsDirectory: 'migrations/project',
    projectMigrationRecoveryDirectory: path.join(root, 'project-migration-recovery'),
    appVersion: '0.1.0',
    recentProjects: appRuntime.recentProjects,
    clock,
  });
  return {
    parent,
    appRuntime,
    workspace,
    structure: new ProjectStructureService(workspace, { clock }),
    drafts: new DraftService(workspace, { clock }),
    versions: new VersionService(workspace, { clock }),
    canon: new EntityCanonService(workspace, { clock }),
    search: new SearchIndexService(workspace, { clock }),
  };
}

async function closeHarness(harness: Harness): Promise<void> {
  await harness.workspace.shutdown();
  await harness.appRuntime.close();
}

async function consumeAll(search: SearchIndexService, projectId: string): Promise<void> {
  for (let index = 0; index < 20; index += 1) {
    const result = await search.processPending(randomUUID(), { projectId, limit: 100 });
    if (result.remaining === 0) return;
  }
  throw new Error('SEARCH_QUEUE_DID_NOT_DRAIN');
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe('M4-01 FTS5 public index and project dictionary', () => {
  it('drains the real utility search queue after writes and reopening without manual rebuild', async () => {
    const harness = await createHarness();
    try {
      const services = createUtilityProjectServiceContainer({
        projectWorkspace: harness.workspace,
        recovery: new RecoveryService(harness.workspace, {
          backupRootDirectory: path.join(harness.parent, 'backup'),
          clock,
        }),
        candidates: new CandidateService(harness.workspace, { clock }),
        checkpointRequestId: () => randomUUID(),
      });
      const project = await services.projectWorkspace.create(
        randomUUID(),
        { name: '自动索引', channel: '长篇' },
        harness.parent,
      );
      const awaitReady = async () => {
        for (let tick = 0; tick < 100; tick++) {
          if (services.searchTools.getIndexState(project.projectId).status === 'ready') return;
          await new Promise<void>((resolve) => setImmediate(resolve));
        }
        expect(services.searchTools.getIndexState(project.projectId).status).toBe('ready');
      };
      await awaitReady();
      const chapter = services.projectStructure.list(project.projectId).volumes[0]!.chapters[0]!;
      const opened = await services.drafts.open(randomUUID(), {
        projectId: project.projectId,
        chapterId: chapter.id,
      });
      await services.drafts.applyPatch(randomUUID(), {
        projectId: project.projectId,
        chapterId: chapter.id,
        draftId: opened.draftId,
        baseRevision: opened.revision,
        operations: [
          {
            type: 'update',
            logicalBlockId: opened.blocks[0]!.logicalBlockId,
            expectedHash: opened.blocks[0]!.contentHash!,
            content: '作者真实自动检索标记',
          },
        ],
      });
      // Close promptly even if a maintenance callback is pending.
      await services.projectWorkspace.close(randomUUID(), project.projectId);
      await services.projectWorkspace.open(randomUUID(), { workspacePath: project.workspacePath });
      await awaitReady();
      const result = services.searchTools.search({
        projectId: project.projectId,
        query: '自动检索标记',
      });
      expect(result.strategy).toBe('fts');
      expect(result.items.map((item) => item.targetId)).toEqual([opened.draftId]);
    } finally {
      await closeHarness(harness);
    }
  });

  it('does not attempt background writes when a future-schema project has queued work', async () => {
    const harness = await createHarness();
    try {
      const project = await harness.workspace.create(
        randomUUID(),
        { name: '只读索引', channel: '长篇' },
        harness.parent,
      );
      expect(harness.search.getState(project.projectId).pendingCount).toBeGreaterThan(0);
      await harness.workspace.close(randomUUID(), project.projectId);
      const databasePath = path.join(project.workspacePath, 'project.sqlite');
      const raw = new DatabaseSync(databasePath);
      try {
        raw
          .prepare(
            `INSERT INTO schema_migrations(version, name, checksum, applied_at, app_version)
           VALUES(99, 'future', 'future-checksum', ?, '9.0.0')`,
          )
          .run(clock.now().toISOString());
      } finally {
        raw.close();
      }
      const before = await readFile(databasePath);
      harness.workspace.installSearchIndexMaintenance(new SearchIndexBackground(harness.search));
      const write = vi.spyOn(harness.workspace, 'writeProject');
      const consume = vi.spyOn(harness.search, 'processPending');
      await expect(
        harness.workspace.open(randomUUID(), { workspacePath: project.workspacePath }),
      ).resolves.toMatchObject({ databaseMode: 'read-only', compatibility: 'future-schema' });
      for (let tick = 0; tick < 20; tick++)
        await new Promise<void>((resolve) => setImmediate(resolve));
      expect(harness.search.getState(project.projectId)).toMatchObject({ status: 'stale' });
      await harness.workspace.shutdown();
      expect(consume).not.toHaveBeenCalled();
      expect(write).not.toHaveBeenCalled();
      expect(await readFile(databasePath)).toEqual(before);
    } finally {
      await closeHarness(harness);
    }
  });

  it('waits for an in-flight maintenance batch during shutdown without starting another', async () => {
    const harness = await createHarness();
    try {
      const project = await harness.workspace.create(
        randomUUID(),
        { name: '关闭期间索引', channel: '长篇' },
        harness.parent,
      );
      for (let index = 0; index < 10; index++) {
        await harness.canon.create(randomUUID(), {
          projectId: project.projectId,
          authority: 'author',
          entityType: 'item',
          name: `待处理实体${index}`,
          aliases: [],
          summary: '关闭期间待处理',
        });
      }
      let shutdown: Promise<void> | undefined;
      let attempts = 0;
      const search = new SearchIndexService(harness.workspace, {
        clock,
        faultInjector: () => {
          attempts++;
          shutdown ??= harness.workspace.shutdown();
        },
      });
      harness.workspace.installSearchIndexMaintenance(new SearchIndexBackground(search));
      for (let tick = 0; tick < 100 && !shutdown; tick++)
        await new Promise<void>((resolve) => setImmediate(resolve));
      expect(shutdown).toBeDefined();
      await shutdown;
      expect(attempts).toBe(8);
      expect(harness.workspace.activeProject).toBeNull();
      for (let tick = 0; tick < 20; tick++)
        await new Promise<void>((resolve) => setImmediate(resolve));
      expect(attempts).toBe(8);
      await harness.workspace.open(randomUUID(), { workspacePath: project.workspacePath });
      for (
        let tick = 0;
        tick < 100 && search.getState(project.projectId).status !== 'ready';
        tick++
      )
        await new Promise<void>((resolve) => setImmediate(resolve));
      expect(search.getState(project.projectId)).toMatchObject({ status: 'ready', failedCount: 0 });
    } finally {
      await closeHarness(harness);
    }
  });

  it('preserves a title-only null-anchor result for an otherwise empty chapter', async () => {
    const harness = await createHarness();
    try {
      const project = await harness.workspace.create(
        randomUUID(),
        { name: '空章标题', channel: '长篇' },
        harness.parent,
      );
      const chapter = harness.structure.list(project.projectId).volumes[0]!.chapters[0]!;
      const opened = await harness.drafts.open(randomUUID(), {
        projectId: project.projectId,
        chapterId: chapter.id,
      });
      expect(opened.blocks.map((block) => block.text)).toEqual(['']);
      await consumeAll(harness.search, project.projectId);
      await harness.workspace.writeProject(randomUUID(), project.projectId, (connection) => {
        connection
          .prepare('UPDATE chapters SET title = ? WHERE id = ?')
          .run('空白章节标题检索', chapter.id);
      });
      const query = {
        projectId: project.projectId,
        query: '空白章节标题检索',
        sourceTypes: ['draft' as const],
      };
      // SearchToolsService owns the actual utility search implementation including
      // authoritative title fallback. Keep manual indexing for deterministic parity.
      const search = new SearchToolsService(
        harness.workspace,
        new RecoveryService(harness.workspace, {
          backupRootDirectory: path.join(harness.parent, 'backup'),
          clock,
        }),
        () => randomUUID(),
        { clock },
      );
      const stale = search.search(query);
      expect(stale.strategy).toBe('authoritative-like');
      expect(stale.items).toHaveLength(1);
      expect(stale.items[0]).toMatchObject({
        targetId: opened.draftId,
        anchorId: null,
        title: query.query,
      });
      await consumeAll(harness.search, project.projectId);
      const incremental = search.search(query);
      expect(incremental.strategy).toBe('fts');
      expect(incremental.items).toHaveLength(1);
      expect(incremental.items[0]).toMatchObject({
        targetId: opened.draftId,
        anchorId: null,
        title: query.query,
      });
      await search.rebuildIndex(randomUUID(), project.projectId);
      expect(search.search(query)).toEqual(incremental);
    } finally {
      await closeHarness(harness);
    }
  });

  it('stops failed background retries until a later mutation or reopen', async () => {
    const harness = await createHarness();
    try {
      let shouldFail = true;
      let attempts = 0;
      const search = new SearchIndexService(harness.workspace, {
        clock,
        faultInjector: () => {
          attempts += 1;
          if (shouldFail) throw new Error('temporary index error');
        },
      });
      harness.workspace.installSearchIndexMaintenance(new SearchIndexBackground(search));
      const project = await harness.workspace.create(
        randomUUID(),
        { name: '有界重试', channel: '长篇' },
        harness.parent,
      );
      for (let tick = 0; tick < 100; tick++)
        await new Promise<void>((resolve) => setImmediate(resolve));
      const observed = attempts;
      expect(observed).toBeGreaterThan(0);
      expect(search.getState(project.projectId).failedCount).toBeGreaterThan(0);
      for (let tick = 0; tick < 100; tick++)
        await new Promise<void>((resolve) => setImmediate(resolve));
      expect(attempts).toBe(observed);
      await harness.workspace.close(randomUUID(), project.projectId);
      shouldFail = false;
      await harness.workspace.open(randomUUID(), { workspacePath: project.workspacePath });
      for (
        let tick = 0;
        tick < 100 && search.getState(project.projectId).status !== 'ready';
        tick++
      )
        await new Promise<void>((resolve) => setImmediate(resolve));
      expect(search.getState(project.projectId)).toMatchObject({ status: 'ready', failedCount: 0 });
    } finally {
      await closeHarness(harness);
    }
  });

  it('keeps unchanged FTS rows during a queued draft edit and matches a full rebuild', async () => {
    const harness = await createHarness();
    try {
      const project = await harness.workspace.create(
        randomUUID(),
        { name: '增量索引', channel: '长篇' },
        harness.parent,
      );
      const chapter = harness.structure.list(project.projectId).volumes[0]!.chapters[0]!;
      const draft = await harness.drafts.open(randomUUID(), {
        projectId: project.projectId,
        chapterId: chapter.id,
      });
      const seeded = await harness.drafts.applyPatch(randomUUID(), {
        projectId: project.projectId,
        chapterId: chapter.id,
        draftId: draft.draftId,
        baseRevision: draft.revision,
        operations: Array.from({ length: 20 }, (_, index) => ({
          type: 'insert' as const,
          clientBlockId: `fts-${index}`,
          afterLogicalBlockId: draft.blocks[0]!.logicalBlockId,
          block: {
            blockType: 'paragraph' as const,
            content: `相同检索标记 ${index}`,
            attributes: {},
          },
        })),
      });
      await consumeAll(harness.search, project.projectId);
      const target = seeded.blocks[10]!;
      const rows = () =>
        harness.workspace.readProject(project.projectId, (connection) =>
          connection
            .prepare(
              'SELECT rowid, logical_block_id, body FROM fts_draft_blocks WHERE draft_id = ? AND logical_block_id <> ? ORDER BY logical_block_id',
            )
            .all(draft.draftId, target.logicalBlockId),
        );
      await harness.workspace.writeProject(randomUUID(), project.projectId, (connection) => {
        connection
          .prepare(
            'UPDATE fts_draft_blocks SET rowid = rowid + 1000 WHERE draft_id = ? AND logical_block_id = ?',
          )
          .run(draft.draftId, seeded.blocks[1]!.logicalBlockId);
      });
      const oldRows = rows();
      await harness.drafts.applyPatch(randomUUID(), {
        projectId: project.projectId,
        chapterId: chapter.id,
        draftId: draft.draftId,
        baseRevision: seeded.revision,
        operations: [
          {
            type: 'update',
            logicalBlockId: target.logicalBlockId,
            expectedHash: target.contentHash!,
            content: '更改后的检索标记',
          },
        ],
      });
      await consumeAll(harness.search, project.projectId);
      expect(rows()).toEqual(oldRows);
      const query = { projectId: project.projectId, query: '检索标记', limit: 100 };
      const incremental = harness.search.search(query);
      await harness.search.rebuild(randomUUID(), project.projectId);
      expect(harness.search.search(query)).toEqual(incremental);
    } finally {
      await closeHarness(harness);
    }
  });

  it('retains failed research rebuilds as durable retry targets', async () => {
    const harness = await createHarness();
    try {
      const project = await harness.workspace.create(
        randomUUID(),
        { name: '研究索引故障恢复', channel: '长篇' },
        harness.parent,
      );
      const research = new ResearchService(harness.workspace, { clock });
      const note = (
        await research.createNote(randomUUID(), {
          projectId: project.projectId,
          title: '研究目标',
          body: '独立研究索引恢复标记',
          sourceUri: null,
          tags: [],
        })
      ).notes[0]!;
      const failing = new SearchIndexService(harness.workspace, {
        clock,
        faultInjector: (target) => {
          if (target.targetType === 'research') throw new Error('research indexing unavailable');
        },
      });
      expect(await failing.rebuild(randomUUID(), project.projectId)).toMatchObject({
        status: 'stale',
        failedCount: 1,
      });
      expect(failing.getState(project.projectId)).toMatchObject({
        status: 'stale',
        failedCount: 1,
      });
      expect(
        research
          .list({ projectId: project.projectId, query: '索引恢复标记' })
          .notes.map((item) => item.id),
      ).toEqual([note.id]);
      await harness.workspace.close(randomUUID(), project.projectId);
      await harness.workspace.open(randomUUID(), { workspacePath: project.workspacePath });
      expect(harness.search.getState(project.projectId)).toMatchObject({
        status: 'stale',
        failedCount: 1,
      });
      await consumeAll(harness.search, project.projectId);
      expect(harness.search.getState(project.projectId)).toMatchObject({
        status: 'ready',
        failedCount: 0,
      });
      const result = harness.search.search({
        projectId: project.projectId,
        query: '索引恢复标记',
        sourceTypes: ['research'],
        limit: 10,
      });
      expect(result.strategy).toBe('fts');
      expect(result.items.map((item) => item.targetId)).toEqual([note.id]);
    } finally {
      await closeHarness(harness);
    }
  });

  it('indexes authority sources and falls back while stale', async () => {
    const harness = await createHarness();
    try {
      const project = await harness.workspace.create(
        randomUUID(),
        { name: '检索项目', channel: '长篇' },
        harness.parent,
      );
      const chapter = harness.structure.list(project.projectId).volumes[0]!.chapters[0]!;
      const opened = await harness.drafts.open(randomUUID(), {
        projectId: project.projectId,
        chapterId: chapter.id,
      });
      await harness.workspace.writeProject(randomUUID(), project.projectId, (connection) => {
        connection
          .prepare('UPDATE chapters SET title = ? WHERE id = ?')
          .run('唯一章题检索词', chapter.id);
      });
      const saved = await harness.drafts.saveSnapshot(randomUUID(), {
        projectId: project.projectId,
        chapterId: chapter.id,
        draftId: opened.draftId,
        blocks: [
          {
            clientBlockId: opened.blocks[0]!.logicalBlockId,
            logicalBlockId: opened.blocks[0]!.logicalBlockId,
            blockType: 'paragraph',
            text: '玄烛城夜雨长街暗号只在更鼓之后启用。',
            attributes: {},
          },
          {
            clientBlockId: randomUUID(),
            logicalBlockId: null,
            blockType: 'paragraph',
            text: '兼容检索必须保留全角原文代号ＡＢＣ，不得把摘要改写成半角。',
            attributes: {},
          },
          {
            clientBlockId: randomUUID(),
            logicalBlockId: null,
            blockType: 'paragraph',
            text: '这一段只用于验证章节标题命中不会按正文块重复返回。',
            attributes: {},
          },
        ],
      });
      const version = await harness.versions.create(randomUUID(), {
        projectId: project.projectId,
        chapterId: chapter.id,
        draftId: saved.draftId,
        baseRevision: saved.revision,
        title: '夜雨留档',
      });
      const entity = (
        await harness.canon.create(randomUUID(), {
          projectId: project.projectId,
          authority: 'author',
          entityType: 'location',
          name: '玄烛城夜雨长街',
          aliases: ['夜雨街'],
          summary: '暗号交接地点',
        })
      ).entities[0]!;
      await harness.canon.setFact(randomUUID(), {
        projectId: project.projectId,
        authority: 'author',
        entityId: entity.id,
        factKey: 'signal',
        value: { phrase: '玄烛城夜雨' },
        description: '更鼓后生效',
        sourceType: 'author',
        sourceId: null,
      });

      expect(harness.search.getState(project.projectId)).toMatchObject({
        status: 'stale',
        pendingCount: 3,
      });
      await consumeAll(harness.search, project.projectId);
      expect(harness.search.getState(project.projectId)).toMatchObject({
        status: 'ready',
        pendingCount: 0,
        failedCount: 0,
      });

      const longQuery = harness.search.search({
        projectId: project.projectId,
        query: '玄烛城夜雨',
        limit: 20,
      });
      expect(longQuery.strategy).toBe('fts');
      expect(new Set(longQuery.items.map((item) => item.sourceType))).toEqual(
        new Set(['draft', 'version', 'entity']),
      );
      expect(longQuery.items.find((item) => item.sourceType === 'version')?.targetId).toBe(
        version.versionId,
      );
      expect(longQuery.items.find((item) => item.sourceType === 'entity')?.targetId).toBe(
        entity.id,
      );

      const titleQuery = harness.search.search({
        projectId: project.projectId,
        query: '唯一章题检索词',
        sourceTypes: ['draft'],
        limit: 20,
      });
      expect(titleQuery.items).toHaveLength(1);
      expect(titleQuery.items[0]).toMatchObject({ anchorId: null, title: '唯一章题检索词' });

      const compatibilityQuery = harness.search.search({
        projectId: project.projectId,
        query: 'ABC',
        sourceTypes: ['draft'],
        limit: 20,
      });
      expect(compatibilityQuery.items).toHaveLength(1);
      expect(compatibilityQuery.items[0]!.excerpt).toContain('ＡＢＣ');
      expect(compatibilityQuery.items[0]!.excerpt).not.toContain('代号ABC');

      const aliasQuery = harness.search.search({
        projectId: project.projectId,
        query: '夜雨街',
        sourceTypes: ['entity'],
        limit: 20,
      });
      expect(aliasQuery.items).toHaveLength(1);
      expect(aliasQuery.items[0]!.excerpt).toContain('夜雨街');
      expect(aliasQuery.items[0]!.excerpt).not.toContain('["夜雨街"]');

      const shortQuery = harness.search.search({
        projectId: project.projectId,
        query: '城',
        limit: 20,
      });
      expect(shortQuery.strategy).toBe('authoritative-like');
      expect(shortQuery.items.length).toBeGreaterThan(0);

      await harness.search.upsertDictionary(randomUUID(), {
        projectId: project.projectId,
        authority: 'author',
        term: '夜雨',
        category: 'location',
        action: 'alias',
        replacementTerm: '玄烛城夜雨',
        notes: '项目内简称',
      });
      const aliased = harness.search.search({
        projectId: project.projectId,
        query: '夜雨',
        limit: 20,
      });
      expect(aliased).toMatchObject({ strategy: 'dictionary', normalizedQuery: '玄烛城夜雨' });
      expect(aliased.items.length).toBeGreaterThan(0);
      await expect(
        Promise.resolve().then(() =>
          harness.search.upsertDictionary(randomUUID(), {
            projectId: project.projectId,
            authority: 'ai',
            term: '伪词',
            category: 'custom',
            action: 'canonical',
            replacementTerm: null,
            notes: '',
          }),
        ),
      ).rejects.toMatchObject({ code: 'SEARCH_DICTIONARY_AUTHOR_REQUIRED' });

      const changed = await harness.drafts.applyPatch(randomUUID(), {
        projectId: project.projectId,
        chapterId: chapter.id,
        draftId: saved.draftId,
        baseRevision: saved.revision,
        operations: [
          {
            type: 'update',
            logicalBlockId: saved.blocks[0]!.logicalBlockId,
            expectedHash: saved.blocks[0]!.contentHash!,
            content: '新月碑文仅存于当前活动正文，历史留档没有这句话。',
          },
        ],
      });
      expect(changed.revision).toBe(saved.revision + 1);
      const staleResult = harness.search.search({
        projectId: project.projectId,
        query: '新月碑文',
        sourceTypes: ['draft'],
      });
      expect(staleResult).toMatchObject({ strategy: 'authoritative-like', indexStatus: 'stale' });
      expect(staleResult.items).toHaveLength(1);

      await consumeAll(harness.search, project.projectId);
      const freshResult = harness.search.search({
        projectId: project.projectId,
        query: '新月碑文',
        sourceTypes: ['draft'],
      });
      expect(freshResult).toMatchObject({ strategy: 'fts', indexStatus: 'ready' });
      expect(freshResult.items).toHaveLength(1);

      await harness.workspace.writeProject(randomUUID(), project.projectId, (connection) => {
        connection.prepare('DELETE FROM fts_draft_blocks WHERE draft_id = ?').run(saved.draftId);
      });
      expect(
        harness.search.search({
          projectId: project.projectId,
          query: '新月碑文',
          sourceTypes: ['draft'],
        }).items,
      ).toEqual([]);
      const rebuilt = await harness.search.rebuild(randomUUID(), project.projectId);
      expect(rebuilt).toMatchObject({ status: 'ready', failedCount: 0, draftCount: 1 });
      await harness.search.rebuild(randomUUID(), project.projectId);
      expect(
        harness.workspace.readProject(
          project.projectId,
          (db) =>
            db
              .prepare('SELECT count(*) AS total FROM fts_draft_blocks WHERE draft_id=?')
              .get(saved.draftId)?.total,
        ),
      ).toBe(BigInt(saved.blocks.length));
      expect(
        harness.search.search({
          projectId: project.projectId,
          query: '新月碑文',
          sourceTypes: ['draft'],
        }).items,
      ).toHaveLength(1);
    } finally {
      await closeHarness(harness);
    }
  });

  it('retries failed indexing and blocks cross-project leakage', async () => {
    const harness = await createHarness();
    try {
      const project = await harness.workspace.create(
        randomUUID(),
        { name: '故障项目', channel: '长篇' },
        harness.parent,
      );
      await consumeAll(harness.search, project.projectId);
      const entity = (
        await harness.canon.create(randomUUID(), {
          projectId: project.projectId,
          authority: 'author',
          entityType: 'character',
          name: '沈照',
          aliases: [],
          summary: '索引故障目标',
        })
      ).entities[0]!;
      const failing = new SearchIndexService(harness.workspace, {
        clock,
        faultInjector: (target) => {
          if (target.targetType === 'entity' && target.targetId === entity.id) {
            throw Object.assign(new Error('injected-search-index-failure'), {
              code: 'INJECTED_INDEX_FAILURE',
            });
          }
        },
      });
      const failed = await failing.processPending(randomUUID(), {
        projectId: project.projectId,
        limit: 100,
      });
      expect(failed).toMatchObject({ status: 'stale', failed: 1, remaining: 1 });
      expect(failing.getState(project.projectId)).toMatchObject({
        status: 'stale',
        failedCount: 1,
        lastErrorCode: 'INJECTED_INDEX_FAILURE',
      });
      await harness.canon.create(randomUUID(), {
        projectId: project.projectId,
        authority: 'author',
        entityType: 'character',
        name: '待处理新目标',
        aliases: [],
        summary: '用于验证旧失败错误码不会被后续成功的pending写入清空',
      });
      const partial = await harness.search.processPending(randomUUID(), {
        projectId: project.projectId,
        limit: 1,
      });
      expect(partial).toMatchObject({ status: 'stale', succeeded: 1, remaining: 1 });
      expect(harness.search.getState(project.projectId)).toMatchObject({
        status: 'stale',
        failedCount: 1,
        lastErrorCode: 'INJECTED_INDEX_FAILURE',
      });
      await consumeAll(harness.search, project.projectId);
      expect(harness.search.getState(project.projectId)).toMatchObject({
        status: 'ready',
        failedCount: 0,
      });

      const foreignProjectId = randomUUID();
      const foreignVolumeId = randomUUID();
      const foreignChapterId = randomUUID();
      const foreignDraftId = randomUUID();
      const foreignBlockId = randomUUID();
      const now = clock.now().toISOString();
      await harness.workspace.writeProject(randomUUID(), project.projectId, (connection) => {
        connection
          .prepare(
            `INSERT INTO projects(id, name, channel, active_style_profile_id, schema_version, created_at, updated_at)
             VALUES(?, 'Foreign', 'test', NULL, 21, ?, ?)`,
          )
          .run(foreignProjectId, now, now);
        connection
          .prepare(
            `INSERT INTO volumes(id, project_id, title, order_key, status, deleted_at)
             VALUES(?, ?, '异项目卷', 2048, 'pending', NULL)`,
          )
          .run(foreignVolumeId, foreignProjectId);
        connection
          .prepare(
            `INSERT INTO chapters(id, volume_id, title, order_key, status, target_word_min, target_word_max, active_draft_id, final_version_id, deleted_at)
             VALUES(?, ?, '异项目章', 2048, 'writing', NULL, NULL, NULL, NULL, NULL)`,
          )
          .run(foreignChapterId, foreignVolumeId);
        connection
          .prepare(
            `INSERT INTO drafts(id, chapter_id, status, revision, created_at, updated_at)
             VALUES(?, ?, 'active', 0, ?, ?)`,
          )
          .run(foreignDraftId, foreignChapterId, now, now);
        connection
          .prepare('UPDATE chapters SET active_draft_id = ? WHERE id = ?')
          .run(foreignDraftId, foreignChapterId);
        connection
          .prepare(
            `INSERT INTO draft_blocks(id, draft_id, logical_block_id, order_key, block_type, text, attributes_json, source, locked, content_hash, revision)
             VALUES(?, ?, ?, 1024, 'paragraph', '异项目绝密检索词', '{}', 'manual', 0, NULL, 0)`,
          )
          .run(foreignBlockId, foreignDraftId, foreignBlockId);
      });
      await consumeAll(harness.search, project.projectId);
      expect(
        harness.search.search({
          projectId: project.projectId,
          query: '异项目绝密检索词',
          sourceTypes: ['draft'],
        }).items,
      ).toEqual([]);
    } finally {
      await closeHarness(harness);
    }
  });

  it('filters archived entities before applying the FTS result limit', async () => {
    const harness = await createHarness();
    try {
      const project = await harness.workspace.create(
        randomUUID(),
        { name: '归档实体检索项目', channel: '长篇' },
        harness.parent,
      );
      await consumeAll(harness.search, project.projectId);
      const now = clock.now().toISOString();
      for (const name of ['玄枢密钥甲', '玄枢密钥乙', '玄枢密钥丙']) {
        const created = await harness.canon.create(randomUUID(), {
          projectId: project.projectId,
          authority: 'author',
          entityType: 'item',
          name,
          aliases: [],
          summary: '玄枢密钥玄枢密钥玄枢密钥',
        });
        const entity = created.entities.find((candidate) => candidate.name === name)!;
        await harness.workspace.writeProject(randomUUID(), project.projectId, (connection) => {
          connection
            .prepare("UPDATE entities SET status = 'archived', archived_at = ? WHERE id = ?")
            .run(now, entity.id);
        });
      }
      const activeList = await harness.canon.create(randomUUID(), {
        projectId: project.projectId,
        authority: 'author',
        entityType: 'character',
        name: '现役玄枢使',
        aliases: [],
        summary: '负责保管玄枢密钥',
      });
      const active = activeList.entities.find((candidate) => candidate.name === '现役玄枢使')!;
      await consumeAll(harness.search, project.projectId);

      const result = harness.search.search({
        projectId: project.projectId,
        query: '玄枢密钥',
        sourceTypes: ['entity'],
        includeArchived: false,
        limit: 1,
      });
      expect(result.items).toHaveLength(1);
      expect(result.items[0]!.targetId).toBe(active.id);
    } finally {
      await closeHarness(harness);
    }
  });
});
