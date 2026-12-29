import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { openAppRuntime } from '../../packages/core-service/src/app-runtime.js';
import { HardenedConstraintPackageService } from '../../packages/core-service/src/constraint-package-hardening.js';
import { DraftService } from '../../packages/core-service/src/draft.js';
import { ProjectStructureService } from '../../packages/core-service/src/project-structure.js';
import { ProjectWorkspaceService } from '../../packages/core-service/src/project-workspace.js';
import { SearchIndexService } from '../../packages/core-service/src/search-index.js';
import { VersionService } from '../../packages/core-service/src/version.js';
import { LongformAiService } from '../../packages/core-service/src/longform-ai-service.js';

interface GateConfig {
  readonly decisionRule: {
    readonly minimumCriticalCoverage: number;
    readonly minimumFtsRecall: number;
    readonly maximumSemanticOnlyCriticalMissRate: number;
  };
  readonly scenarios: readonly {
    readonly id: string;
    readonly critical: boolean;
    readonly route: 'fts' | 'structure' | 'digest-context' | 'semantic-only';
    readonly query: string;
    readonly expectedNeedle: string;
  }[];
}

const temporaryDirectories: string[] = [];
const now = '2026-08-13T11:00:00.000Z';
const clock = { now: () => new Date(now) };

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe('M11-07 semantic retrieval evidence gate', () => {
  it('measures actual retrieval and distinguishes untested semantic coverage', async () => {
    const config = JSON.parse(
      await readFile('evals/m11-07-semantic-retrieval-gate.json', 'utf8'),
    ) as GateConfig;
    const root = await mkdtemp(path.join(tmpdir(), 'worldforge-m11-07-retrieval-gate-'));
    temporaryDirectories.push(root);
    const parent = path.join(root, 'projects');
    await mkdir(parent, { recursive: true });
    const runtime = await openAppRuntime({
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
      recentProjects: runtime.recentProjects,
      clock,
    });
    try {
      const project = await workspace.create(
        randomUUID(),
        { name: '语义检索证据门', channel: '长篇' },
        parent,
      );
      const structureService = new ProjectStructureService(workspace, { clock });
      const initial = structureService.list(project.projectId);
      const volume = initial.volumes[0]!;
      const first = volume.chapters[0]!;
      await structureService.updateChapter(randomUUID(), {
        projectId: project.projectId,
        chapterId: first.id,
        patch: { title: '雨夜旧约' },
      });
      const withSecond = await structureService.createChapter(randomUUID(), {
        projectId: project.projectId,
        volumeId: volume.id,
        title: '跨卷回响',
        placement: { kind: 'end' },
      });
      const second = withSecond.volumes[0]!.chapters[1]!;
      const drafts = new DraftService(workspace, { clock });
      const versions = new VersionService(workspace, { clock });
      const opened = await drafts.open(randomUUID(), {
        projectId: project.projectId,
        chapterId: first.id,
      });
      const block = opened.blocks[0]!;
      const edited = await drafts.applyPatch(randomUUID(), {
        projectId: project.projectId,
        chapterId: first.id,
        draftId: opened.draftId,
        baseRevision: opened.revision,
        operations: [
          {
            type: 'update',
            logicalBlockId: block.logicalBlockId,
            expectedHash: block.contentHash!,
            content: '守灯人交出铜铃暗号，约定钟楼醒来时再见。',
          },
        ],
      });
      const version = await versions.create(randomUUID(), {
        projectId: project.projectId,
        chapterId: first.id,
        draftId: edited.draftId,
        baseRevision: edited.revision,
        title: '雨夜旧约定稿',
      });
      const longform = new LongformAiService(workspace, { clock });
      const finalizingVersions = new VersionService(workspace, { clock, digests: longform });
      await finalizingVersions.setFinal(randomUUID(), {
        projectId: project.projectId,
        chapterId: first.id,
        versionId: version.versionId,
      });
      const search = new SearchIndexService(workspace, { clock });
      await search.rebuild(randomUUID(), project.projectId);
      const structure = structureService.list(project.projectId);
      const memory = new HardenedConstraintPackageService(workspace);
      const chapterTitles = structure.volumes.flatMap((item) =>
        item.chapters.map((chapter) => chapter.title),
      );

      let distant = second;
      for (let i = 0; i < 12; i++) {
        const updated = await structureService.createChapter(randomUUID(), {
          projectId: project.projectId,
          volumeId: volume.id,
          title: `间隔章${i + 1}`,
          placement: { kind: 'end' },
        });
        distant = updated.volumes[0]!.chapters.at(-1)!;
      }
      const recall = (query: string) =>
        Object.values(
          memory.build({
            projectId: project.projectId,
            chapterId: distant.id,
            taskType: 'chapter',
            query,
            maxSupplementalResults: 0,
          }).sections,
        )
          .flat()
          .filter((s) => s.sourceType === 'chapter_digest');
      expect(recall('无关的荒野')).toHaveLength(0);
      expect(recall('人物履行早先约定').map((s) => s.chapterId)).toEqual([first.id]);

      const results = config.scenarios.map((scenario) => {
        if (scenario.route === 'semantic-only') {
          return {
            ...scenario,
            passed: recall(scenario.query).some(
              (source) =>
                source.chapterId === first.id && source.content.includes(scenario.expectedNeedle),
            ),
          };
        }
        if (scenario.route === 'fts') {
          const result = search.search({
            projectId: project.projectId,
            query: scenario.query,
            sourceTypes: ['draft', 'version', 'entity'],
            limit: 20,
          });
          return {
            ...scenario,
            passed: result.items.some((item) => item.excerpt.includes(scenario.expectedNeedle)),
          };
        }
        if (scenario.route === 'structure') {
          return {
            ...scenario,
            passed: chapterTitles
              .filter((title) => title.includes(scenario.query))
              .includes(scenario.expectedNeedle),
          };
        }
        const constraints = memory.build({
          projectId: project.projectId,
          chapterId: second.id,
          taskType: 'chapter',
          query: scenario.query,
          maxInputTokens: 16_384,
          safetyMarginTokens: 512,
        });
        const passed = Object.values(constraints.sections)
          .flat()
          .some(
            (source) =>
              source.sourceType === 'chapter_digest' &&
              source.chapterId === first.id &&
              source.content.includes(version.versionId) &&
              source.content.includes(scenario.expectedNeedle),
          );
        return { ...scenario, passed };
      });
      const critical = results.filter((result) => result.critical);
      const fts = results.filter((result) => result.route === 'fts');
      const paraphrases = results.filter((result) => result.route === 'semantic-only');
      expect(paraphrases.length).toBeGreaterThan(0);
      const criticalCoverage = critical.filter((result) => result.passed).length / critical.length;
      const ftsRecall = fts.filter((result) => result.passed).length / fts.length;
      const paraphraseMissRate =
        paraphrases.filter((result) => !result.passed).length / paraphrases.length;
      const decision =
        criticalCoverage >= config.decisionRule.minimumCriticalCoverage &&
        ftsRecall >= config.decisionRule.minimumFtsRecall &&
        paraphraseMissRate <= config.decisionRule.maximumSemanticOnlyCriticalMissRate
          ? 'sample-covered'
          : 'vector-evaluation-required';

      expect(criticalCoverage).toBeGreaterThanOrEqual(config.decisionRule.minimumCriticalCoverage);
      expect(ftsRecall).toBeGreaterThanOrEqual(config.decisionRule.minimumFtsRecall);
      expect(paraphraseMissRate).toBeLessThanOrEqual(
        config.decisionRule.maximumSemanticOnlyCriticalMissRate,
      );
      const vectorTables = workspace.readProject(project.projectId, (database) =>
        database
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND (name LIKE '%vector%' OR name LIKE '%embedding%')",
          )
          .all(),
      );
      expect(vectorTables).toEqual([]);
      process.stdout.write(
        `${JSON.stringify({ benchmark: 'm11-07-semantic-retrieval-gate', decision, criticalCoverage, ftsRecall, paraphraseMissRate, results })}\n`,
      );
    } finally {
      await workspace.shutdown();
      await runtime.close();
    }
  }, 30_000);
});
