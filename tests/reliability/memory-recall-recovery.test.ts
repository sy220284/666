import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { memoryIntentKey } from '@worldforge/contracts';
import { afterEach, expect, it } from 'vitest';

import { finalizeConstraints } from '../../packages/core-service/src/constraint-package-authority.js';
import {
  MEMORY_RECALL_PROMPT_ID,
  readMemoryRecall,
  selectedMemoryEvidence,
} from '../../packages/core-service/src/semantic-memory.js';
import {
  cleanupContinuityHarnesses,
  closeContinuityHarness,
  createContinuityHarness,
} from '../integration/continuity-hardening-harness.js';
import { StoryKnowledgeProjectionService } from '../../packages/core-service/src/story-knowledge-service.js';

afterEach(cleanupContinuityHarnesses);

it('restores completed memory receipts as historical evidence without carrying consent into the new project', async () => {
  const h = await createContinuityHarness();
  try {
    const project = await h.workspace.create(
      randomUUID(),
      { name: '前文查找恢复', channel: '长篇' },
      h.parent,
    );
    const projectId = project.projectId;
    const volume = h.structure.list(projectId).volumes[0]!;
    const past = volume.chapters[0]!;
    const sample = '少年将半枚铜铃留在她掌中，约好钟楼醒来时再见。';
    const draft = await h.drafts.open(randomUUID(), { projectId, chapterId: past.id });
    const saved = await h.drafts.saveSnapshot(randomUUID(), {
      projectId,
      chapterId: past.id,
      draftId: draft.draftId,
      blocks: [
        {
          clientBlockId: randomUUID(),
          logicalBlockId: null,
          blockType: 'paragraph',
          text: sample,
          attributes: {},
        },
      ],
    });
    const version = await h.versions.create(randomUUID(), {
      projectId,
      chapterId: past.id,
      draftId: saved.draftId,
      baseRevision: saved.revision,
      title: '前文定稿',
      versionType: 'manual',
    });
    await h.versions.setFinal(randomUUID(), {
      projectId,
      chapterId: past.id,
      versionId: version.versionId,
    });
    const story = await h.structure.createChapter(randomUUID(), {
      projectId,
      volumeId: volume.id,
      title: '重逢',
    });
    const chapterId = story.volumes[0]!.chapters.at(-1)!.id;
    const intentKey = memoryIntentKey({
      source: { sourceType: 'direct_chapter_goal', chapterGoal: '多年以后再见' },
      targetLanguage: 'zh-CN',
      targetCharacters: 1500,
      styleInstructions: [],
    });
    const scope = {
      query: '隐含的重逢约定',
      intentKey,
      rangeStart: 1,
      rangeEnd: 1,
      offset: 0,
      maxCharacters: 2000,
    };
    const preview = h.generation.prepareMemoryRecall(projectId, chapterId, scope);
    const constraints = finalizeConstraints({
      projectId,
      chapterId,
      taskType: 'validate',
      snapshotSource: 'fallback_live_query',
      sections: { P0: [], P1: [], P2: [], P3: [], P4: [] },
      budget: { maxInputTokens: 32768, safetyMarginTokens: 0, usableTokens: 32768 },
      trimLog: [],
    });
    const run = await h.generation.create(randomUUID(), {
      projectId,
      chapterId,
      runType: 'validate',
      promptId: MEMORY_RECALL_PROMPT_ID,
      promptVersion: 1,
      outputMode: 'text',
      providerId: 'stub',
      actualModel: 'stub',
      supportStatus: 'unverified',
      baseDraftId: null,
      baseDraftRevision: null,
      constraintPackage: constraints,
      inputSources: [
        {
          sourceType: 'scope',
          sourceId: chapterId,
          sourceOrder: 0,
          contentHash: preview.snapshotHash,
          metadata: { purpose: 'memory_recall', scope: preview.scope },
        },
      ],
    });
    await h.generation.markRunning(randomUUID(), { projectId, runId: run.runId });
    const passage = preview.passages[0]!;
    // Complete through the production evidence validator and transaction; no external model.
    const completed = await h.generation.completeMemoryRecall(randomUUID(), {
      projectId,
      chapterId,
      runId: run.runId,
      request: {
        ...preview.scope,
        expectedSnapshotHash: preview.snapshotHash,
        authorApproved: true,
      },
      output: { matches: [{ passageId: passage.id, quote: sample }] },
      usage: { inputTokens: 321, outputTokens: 123 },
    });
    expect(completed.status).toBe('succeeded');
    const selection = { runId: run.runId, evidenceIds: [passage.id] };
    const before = h.workspace.readProject(projectId, (db) => ({
      receipt: readMemoryRecall(db, projectId, chapterId, run.runId),
      selected: selectedMemoryEvidence(db, projectId, chapterId, intentKey, selection),
      record: db.prepare('SELECT * FROM semantic_memory_recalls WHERE run_id=?').get(run.runId),
    }));
    expect(before.receipt).toMatchObject({ status: 'current', evidence: [{ quote: sample }] });
    expect(before.selected).toHaveLength(1);

    const restoreParent = path.join(h.parent, 'restored');
    await mkdir(restoreParent);
    const checkpoint = await h.recovery.createOperationCheckpoint(randomUUID(), {
      projectId,
      operation: 'replace',
    });
    const requestId = randomUUID();
    const restored = await h.recovery.restoreCheckpoint(
      requestId,
      { projectId, backupId: checkpoint.backupId },
      restoreParent,
    );
    expect(restored.projectId).toBe(requestId);
    expect(restored.projectId).not.toBe(projectId);
    expect(h.workspace.activeProject?.projectId).toBe(projectId);
    // Restore is a copy; the original receipt and its current authorization are unchanged.
    expect(
      h.workspace.readProject(projectId, (db) =>
        db.prepare('SELECT * FROM semantic_memory_recalls WHERE run_id=?').get(run.runId),
      ),
    ).toEqual(before.record);
    expect(
      h.workspace.readProject(projectId, (db) =>
        readMemoryRecall(db, projectId, chapterId, run.runId),
      ),
    ).toEqual(before.receipt);

    await h.workspace.close(randomUUID(), projectId);
    const opened = await h.workspace.open(randomUUID(), { workspacePath: restored.workspacePath });
    expect(opened.projectId).toBe(restored.projectId);
    const receipt = new StoryKnowledgeProjectionService(h.workspace).project({
      view: 'memory_recall_result',
      projectId: opened.projectId,
      chapterId,
      runId: run.runId,
    });
    expect(receipt).toMatchObject({
      view: 'memory_recall_result',
      result: { ...before.receipt, status: 'stale' },
    });
    expect(h.generation.get({ projectId: opened.projectId, runId: run.runId })).toMatchObject({
      projectId: opened.projectId,
      chapterId,
      status: 'succeeded',
      inputTokens: 321,
      outputTokens: 123,
    });
    h.workspace.readProject(opened.projectId, (db) => {
      expect(
        db.prepare('SELECT * FROM semantic_memory_recalls WHERE run_id=?').get(run.runId),
      ).toEqual({ ...before.record, project_id: opened.projectId });
      expect(readMemoryRecall(db, projectId, chapterId, run.runId)).toBeNull();
      expect(() =>
        selectedMemoryEvidence(db, opened.projectId, chapterId, intentKey, selection),
      ).toThrow('stale or belong to another writing request');
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    });
    expect(
      h.versions.list({ projectId: opened.projectId, chapterId: past.id }).finalVersionId,
    ).toBe(version.versionId);
    expect(
      h.versions.get({
        projectId: opened.projectId,
        chapterId: past.id,
        versionId: version.versionId,
      }).blocks[0]?.text,
    ).toBe(sample);
  } finally {
    await closeContinuityHarness(h);
  }
});
