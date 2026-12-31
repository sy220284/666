import { randomUUID } from 'node:crypto';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterEach, describe, expect, it } from 'vitest';

import { readCandidateSemanticReview } from '../../packages/core-service/src/candidate-semantic-review-read.js';
import { ConstraintPackageService } from '../../packages/core-service/src/constraint-package.js';
import { GenerationRunService } from '../../packages/core-service/src/generation-run.js';
import { GenerationSourceResolver } from '../../packages/core-service/src/generation-source-resolver.js';
import { remapProjectIdentity } from '../../packages/core-service/src/recovery.js';
import {
  prepareProjectClone,
  projectCloneAction,
} from '../../packages/core-service/src/recovery/project-clone-policy.js';

import {
  cleanupCandidateApplyDirectories,
  closeCandidateApplyHarness,
  createCandidateApplyHarness,
  createTwoBlockDraft,
} from './candidate-apply-fixture.js';

afterEach(cleanupCandidateApplyDirectories);

const temporaryDirectories: string[] = [];

function openDatabase(databasePath: string): DatabaseSync {
  return new DatabaseSync(databasePath, {
    allowExtension: false,
    enableForeignKeyConstraints: true,
    readBigInts: true,
  });
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe('M1-08 recovered project identity remap', () => {
  it('classifies M11 relationship, validation, and M12 Journal tables for identity remap', () => {
    expect(projectCloneAction('character_relationships')).toBe('clone-remap');
    expect(projectCloneAction('validation_exceptions')).toBe('clone-remap');
    expect(projectCloneAction('project_journal_preferences')).toBe('clone-remap');
    expect(projectCloneAction('project_journal_entries')).toBe('clone-remap');
    expect(projectCloneAction('candidate_semantic_reviews')).toBe('clone-remap');
  });

  it('preserves historical semantic recall receipts for project identity remapping', () => {
    const db = new DatabaseSync(':memory:');
    try {
      db.exec(
        "CREATE TABLE semantic_memory_recalls(run_id TEXT PRIMARY KEY); INSERT INTO semantic_memory_recalls VALUES ('old-run')",
      );
      expect(projectCloneAction('semantic_memory_recalls')).toBe('clone-remap');
      prepareProjectClone(db, '2026-08-15T00:00:00.000Z');
      expect(db.prepare('SELECT * FROM semantic_memory_recalls').all()).toEqual([
        { run_id: 'old-run' },
      ]);
    } finally {
      db.close();
    }
  });

  it('remaps Journal ownership while preserving the derived entry and author note', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'worldforge-journal-remap-'));
    temporaryDirectories.push(directory);
    const databasePath = path.join(directory, 'project.sqlite');
    const previousProjectId = randomUUID();
    const nextProjectId = randomUUID();
    const entryId = randomUUID();
    const database = openDatabase(databasePath);
    try {
      database.exec(`
        CREATE TABLE projects(
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        ) STRICT;
        CREATE TABLE project_journal_preferences(
          project_id TEXT PRIMARY KEY REFERENCES projects(id),
          schedule TEXT NOT NULL,
          updated_at TEXT NOT NULL
        ) STRICT;
        CREATE TABLE project_journal_entries(
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id),
          period_type TEXT NOT NULL,
          period_start TEXT NOT NULL,
          period_end TEXT NOT NULL,
          source_revision INTEGER NOT NULL,
          source_hash TEXT NOT NULL,
          deterministic_summary_json TEXT NOT NULL,
          ai_summary TEXT,
          author_note TEXT,
          generation_run_id TEXT,
          status TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        ) STRICT;
      `);
      database
        .prepare('INSERT INTO projects(id, name, created_at, updated_at) VALUES(?, ?, ?, ?)')
        .run(previousProjectId, '原项目', '2026-08-15T00:00:00.000Z', '2026-08-15T00:00:00.000Z');
      database
        .prepare(
          'INSERT INTO project_journal_preferences(project_id, schedule, updated_at) VALUES(?, ?, ?)',
        )
        .run(previousProjectId, 'daily', '2026-08-15T00:10:00.000Z');
      database
        .prepare(
          `INSERT INTO project_journal_entries(
             id, project_id, period_type, period_start, period_end,
             source_revision, source_hash, deterministic_summary_json,
             ai_summary, author_note, generation_run_id, status, created_at, updated_at
           ) VALUES(?, ?, 'daily', ?, ?, 3, ?, '{}', NULL, ?, NULL, 'deterministic', ?, ?)`,
        )
        .run(
          entryId,
          previousProjectId,
          '2026-08-14T00:00:00.000Z',
          '2026-08-15T00:00:00.000Z',
          'a'.repeat(64),
          '恢复后继续写第二章',
          '2026-08-15T00:10:00.000Z',
          '2026-08-15T00:10:00.000Z',
        );
    } finally {
      database.close();
    }

    remapProjectIdentity(
      databasePath,
      previousProjectId,
      nextProjectId,
      '恢复副本',
      '2026-08-15T01:00:00.000Z',
    );

    const verified = openDatabase(databasePath);
    try {
      expect(
        verified
          .prepare('SELECT project_id AS projectId, schedule FROM project_journal_preferences')
          .get(),
      ).toEqual({ projectId: nextProjectId, schedule: 'daily' });
      expect(
        verified
          .prepare(
            'SELECT id, project_id AS projectId, author_note AS authorNote FROM project_journal_entries',
          )
          .get(),
      ).toEqual({
        id: entryId,
        projectId: nextProjectId,
        authorNote: '恢复后继续写第二章',
      });
      expect(verified.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally {
      verified.close();
    }
  });

  it('restores nonempty candidate review evidence and its result reference as stale for the new project', async () => {
    const harness = await createCandidateApplyHarness();
    try {
      const { project, chapter, draft } = await createTwoBlockDraft(harness);
      const projectId = project.projectId;
      const chapterId = chapter.id;
      const created = await harness.candidates.createFixture(randomUUID(), {
        projectId,
        chapterId,
        draftId: draft.draftId,
        baseDraftRevision: draft.revision,
        candidateType: 'full',
        completeness: 'complete',
        title: '待复审',
        blocks: [{ blockType: 'paragraph', text: '作者意图需要重新核对。' }],
      });
      if (created.candidateType === 'skeleton') throw new Error('Expected prose candidate.');
      const resolved = new GenerationSourceResolver(
        harness.workspace,
        harness.candidates,
      ).resolveCandidateReview(projectId, chapterId, created.candidateId, created.contentHash);
      const candidate = resolved.candidate;
      const candidateId = candidate.candidateId;
      const candidateHash = candidate.contentHash;
      const blockId = candidate.blocks[0]!.candidateBlockId;
      const constraints = new ConstraintPackageService(harness.workspace).build({
        projectId,
        chapterId,
        taskType: 'validate',
      });
      const runs = new GenerationRunService(harness.workspace);
      const run = await runs.create(randomUUID(), {
        projectId,
        chapterId,
        runType: 'validate',
        promptId: 'worldforge.candidate-review',
        promptVersion: 1,
        outputMode: 'structured',
        providerId: 'stub',
        actualModel: 'stub',
        supportStatus: 'unverified',
        baseDraftId: null,
        baseDraftRevision: null,
        constraintPackage: constraints,
        inputSources: [
          {
            sourceType: 'candidate',
            sourceId: candidateId,
            sourceOrder: 0,
            contentHash: candidateHash,
            metadata: { authorityHash: resolved.authorityHash },
          },
        ],
      });
      await runs.markRunning(randomUUID(), { projectId, runId: run.runId });
      await runs.completeCandidateSemanticReview(randomUUID(), {
        projectId,
        chapterId,
        runId: run.runId,
        candidateId,
        candidateHash,
        authorityHash: resolved.authorityHash,
        constraints,
        selectedPlans: resolved.selectedPlans,
        output: {
          issues: [
            {
              type: 'semantic.hook',
              severity: 'medium',
              candidateBlockId: blockId,
              quote: '作者意图',
              rationale: '目前的问题尚未形成章末悬念。',
              suggestion: '留下一个具体未解决的问题。',
              confidence: 0.8,
              evidenceIds: [blockId],
            },
          ],
        },
      });
      const original = harness.workspace.readProject(projectId, (database) => {
        expect(readCandidateSemanticReview(database, candidate)?.freshness).toBe('current');
        return database
          .prepare('SELECT * FROM candidate_semantic_reviews WHERE run_id = ?')
          .get(run.runId);
      });
      expect(original).toBeDefined();
      await harness.workspace.shutdown();
      const clonedDatabase = path.join(harness.parent, 'recovered-candidate-review.sqlite');
      await copyFile(path.join(project.workspacePath, 'project.sqlite'), clonedDatabase);
      const nextProjectId = randomUUID();
      remapProjectIdentity(
        clonedDatabase,
        projectId,
        nextProjectId,
        '复审恢复副本',
        '2026-07-19T00:00:00.000Z',
      );
      const verified = openDatabase(clonedDatabase);
      try {
        expect(
          verified
            .prepare('SELECT * FROM candidate_semantic_reviews WHERE run_id = ?')
            .get(run.runId),
        ).toEqual({ ...original, project_id: nextProjectId });
        expect(
          verified.prepare('SELECT project_id FROM generation_runs WHERE id = ?').get(run.runId),
        ).toEqual({ project_id: nextProjectId });
        expect(
          verified
            .prepare('SELECT result_type, result_id FROM generation_result_refs WHERE run_id = ?')
            .get(run.runId),
        ).toEqual({ result_type: 'candidate_semantic_review', result_id: run.runId });
        expect(
          readCandidateSemanticReview(verified, { ...candidate, projectId: nextProjectId }),
        ).toMatchObject({
          runId: run.runId,
          candidateHash,
          freshness: 'stale',
          issues: [
            { candidateBlockId: blockId, quote: '作者意图', rangeHint: { start: 0, end: 4 } },
          ],
        });
        expect(verified.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      } finally {
        verified.close();
      }
    } finally {
      await closeCandidateApplyHarness(harness);
    }
  });

  it('rolls back the identity change when foreign_key_check fails before commit', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'worldforge-recovery-remap-'));
    temporaryDirectories.push(directory);
    const databasePath = path.join(directory, 'project.sqlite');
    const previousProjectId = randomUUID();
    const nextProjectId = randomUUID();
    const database = openDatabase(databasePath);
    try {
      database.exec(`
        CREATE TABLE projects(
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        ) STRICT;
        CREATE TABLE project_settings(
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id)
        ) STRICT;
        CREATE TRIGGER inject_invalid_project_reference
        AFTER UPDATE OF id ON projects
        BEGIN
          INSERT INTO project_settings(id, project_id)
          VALUES('invalid-child', 'missing-project');
        END;
      `);
      database
        .prepare('INSERT INTO projects(id, name, created_at, updated_at) VALUES(?, ?, ?, ?)')
        .run(previousProjectId, '原项目', '2026-07-23T00:00:00.000Z', '2026-07-23T00:00:00.000Z');
    } finally {
      database.close();
    }

    expect(() =>
      remapProjectIdentity(
        databasePath,
        previousProjectId,
        nextProjectId,
        '恢复副本',
        '2026-07-23T01:00:00.000Z',
      ),
    ).toThrow('PROJECT_ID_REMAP_FOREIGN_KEY_FAILED');

    const verified = openDatabase(databasePath);
    try {
      expect(verified.prepare('SELECT id, name FROM projects').all()).toEqual([
        { id: previousProjectId, name: '原项目' },
      ]);
      expect(verified.prepare('SELECT COUNT(*) AS count FROM project_settings').get()).toEqual({
        count: 0n,
      });
      expect(verified.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally {
      verified.close();
    }
  });

  it('fails closed when a restored schema contains an unclassified project table', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'worldforge-recovery-policy-'));
    temporaryDirectories.push(directory);
    const databasePath = path.join(directory, 'project.sqlite');
    const previousProjectId = randomUUID();
    const database = openDatabase(databasePath);
    try {
      database.exec(`
        CREATE TABLE projects(
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        ) STRICT;
        CREATE TABLE future_external_artifacts(
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id)
        ) STRICT;
      `);
      database
        .prepare('INSERT INTO projects(id, name, created_at, updated_at) VALUES(?, ?, ?, ?)')
        .run(previousProjectId, '原项目', '2026-08-09T00:00:00.000Z', '2026-08-09T00:00:00.000Z');
    } finally {
      database.close();
    }

    expect(() =>
      remapProjectIdentity(
        databasePath,
        previousProjectId,
        randomUUID(),
        '恢复副本',
        '2026-08-09T01:00:00.000Z',
      ),
    ).toThrow('PROJECT_CLONE_POLICY_INCOMPLETE unknown=future_external_artifacts');
  });
});
