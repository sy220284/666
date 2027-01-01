import { randomUUID } from 'node:crypto';
import { afterEach, it, expect } from 'vitest';
import { recordPublication } from '../../packages/core-service/src/import-export/publication-records.js';
import {
  cleanupContinuityHarnesses,
  createContinuityHarness,
  closeContinuityHarness,
  seedContinuity,
} from './continuity-hardening-harness.js';
afterEach(cleanupContinuityHarnesses);
it('按平台、章节和定稿登记，旧版本不会自动跟随新定稿', async () => {
  const h = await createContinuityHarness();
  try {
    const {
      project: { projectId },
      chapter1: { id: chapterId },
      version: { versionId },
      draft,
    } = await seedContinuity(h);
    const input = {
      projectId,
      versionId,
      platform: '甲站',
      day: '2026-06-12',
      state: 'scheduled' as const,
      remove: false,
    };
    const write = (data: Parameters<typeof recordPublication>[2]) =>
      recordPublication(h.workspace, randomUUID(), data);
    const rows = () =>
      h.workspace.readProject(projectId, (db) =>
        db
          .prepare('SELECT platform,version_id,state FROM publication_records ORDER BY platform')
          .all(),
      );
    await expect(write(input)).rejects.toThrow();
    await h.versions.setFinal(randomUUID(), { projectId, chapterId, versionId });
    await expect(write({ ...input, day: '2026-02-30' })).rejects.toThrow();
    await expect(write({ ...input, versionId: randomUUID() })).rejects.toThrow();
    expect(rows()).toEqual([]);
    await write(input);
    await write({ ...input, platform: '乙站' });
    const published = { ...input, state: 'published' as const };
    await write(published);
    await expect(write({ ...input, remove: true })).rejects.toThrow();
    await expect(write(input)).rejects.toThrow();
    const next = await h.versions.create(randomUUID(), {
      projectId,
      chapterId,
      draftId: draft.draftId,
      baseRevision: draft.revision,
      title: '新版',
    });
    await h.versions.setFinal(randomUUID(), { projectId, chapterId, versionId: next.versionId });
    expect(rows()).toContainEqual({ platform: '甲站', version_id: versionId, state: 'published' });
    await expect(write({ ...published, versionId: next.versionId })).rejects.toThrow();
    await write({ ...published, remove: true });
    expect(rows()).toEqual([{ platform: '乙站', version_id: versionId, state: 'scheduled' }]);
  } finally {
    await closeContinuityHarness(h);
  }
});
