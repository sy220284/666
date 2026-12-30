import { randomUUID } from 'node:crypto';
import { recallStoryMemory } from '../../packages/core-service/src/story-recall.js';
import { it, expect } from 'vitest';
import {
  createContinuityHarness,
  closeContinuityHarness,
  seedContinuity,
} from './continuity-hardening-harness.js';

it('binds only current final prose, retains links through edits and detects replaced finals', async () => {
  const h = await createContinuityHarness();
  try {
    const { project, chapter1, chapter2, draft, version } = await seedContinuity(h);
    const projectId = project.projectId;
    const chapterId = chapter1.id;
    const patch = await h.drafts.applyPatch(randomUUID(), {
      projectId,
      chapterId,
      draftId: draft.draftId,
      baseRevision: draft.revision,
      operations: [
        {
          type: 'update',
          logicalBlockId: draft.blocks[0]!.logicalBlockId,
          expectedHash: draft.blocks[0]!.contentHash!,
          content: '远山云雾遮住归路。',
        },
        {
          type: 'insert',
          afterLogicalBlockId: draft.blocks[0]!.logicalBlockId,
          block: { blockType: 'paragraph', content: '玉佩缺了一角。', attributes: {} },
        },
      ],
    });
    const v = await h.versions.create(randomUUID(), {
      projectId,
      chapterId,
      draftId: draft.draftId,
      baseRevision: patch.revision,
      title: '玉佩',
    });
    const input = { projectId, chapterId, versionId: v.versionId };
    const block = h.versions.get(input).blocks[1]!;
    const link = { chapterId, role: 'plant' as const };
    const create = {
      projectId,
      authority: 'author' as const,
      foreshadowingId: null,
      title: '缺角',
      description: '',
      revealFromChapterId: chapter2.id,
      revealByChapterId: null,
      chapterLinks: [link],
      relations: [],
    };
    const catalog = await h.narrative.saveForeshadowing(randomUUID(), create);
    const edit = {
      ...create,
      foreshadowingId: catalog.foreshadowings.find((x) => x.title === '缺角')!.id,
    };
    const next = {
      versionId: v.versionId,
      blockId: block.logicalBlockId,
      contentHash: block.contentHash,
    };
    const bind = () =>
      h.narrative.saveForeshadowing(randomUUID(), {
        ...edit,
        evidenceChange: { ...link, expected: null, next },
      });
    await expect(bind()).rejects.toMatchObject({ code: 'NARRATIVE_CONFLICT' });
    await h.versions.setFinal(randomUUID(), input);
    await bind();
    const recall = (prior: string[]) =>
      h.workspace.readProject(projectId, (db) =>
        recallStoryMemory(db, projectId, chapter2.id, prior, '远山云雾'),
      );
    expect(recall([]).evidence).toEqual([]);
    expect(recall([chapterId]).evidence).toEqual([
      expect.objectContaining({
        authorBound: true,
        blockId: block.logicalBlockId,
        versionId: v.versionId,
        excerpt: '玉佩缺了一角。',
      }),
    ]);
    await expect(bind()).rejects.toMatchObject({ code: 'NARRATIVE_CONFLICT' });
    const updated = await h.narrative.saveForeshadowing(randomUUID(), {
      ...edit,
      description: '由父亲留下',
    });
    expect(updated.foreshadowings.find((x) => x.id === edit.foreshadowingId)?.chapterLinks).toEqual(
      [{ ...link, evidence: { ...next, freshness: 'current' } }],
    );
    await h.versions.setFinal(randomUUID(), { projectId, chapterId, versionId: version.versionId });
    expect(
      recall([chapterId]).evidence.some(
        (item) => item.authorBound || item.versionId === v.versionId,
      ),
    ).toBe(false);
    const stale = h.narrative.list({
      projectId,
      includeResolved: true,
      query: '',
      referenceChapterId: null,
    });
    expect(stale.foreshadowings.find((x) => x.id === edit.foreshadowingId)?.chapterLinks).toEqual([
      { ...link, evidence: { ...next, freshness: 'stale' } },
    ]);
  } finally {
    await closeContinuityHarness(h);
  }
});
