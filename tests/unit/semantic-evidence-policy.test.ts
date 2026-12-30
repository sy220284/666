import { describe, expect, it } from 'vitest';

import { groundSemanticIssue } from '../../packages/core-service/src/validation/semantic-evidence.js';

const chapterId = '11111111-1111-4111-8111-111111111111';
const blockId = '22222222-2222-4222-8222-222222222222';
const versionId = '33333333-3333-4333-8333-333333333333';
const version = {
  versionId,
  projectId: '44444444-4444-4444-8444-444444444444',
  chapterId,
  finalVersionId: versionId,
  contentHash: 'a'.repeat(64),
};
const blocks = new Map([
  [
    blockId,
    {
      logicalBlockId: blockId,
      blockType: 'paragraph',
      text: '她喊出了密信中的名字。',
      contentHash: 'b'.repeat(64),
      locked: 0,
      orderKey: 1,
    },
  ],
]);
const sourceId = 'knowledge:' + 'x'.repeat(300);
const baseIssue = {
  type: 'semantic.knowledge',
  severity: 'high' as const,
  logicalBlockId: blockId,
  quote: '她喊出了密信中的名字。',
  rationale: '判断角色知情范围，核对当前知情记录。',
  evidenceIds: [blockId, sourceId],
  suggestion: '保留人物行为目的，调整对白中的秘密。',
  confidence: 0.9,
};

describe('语义证据按照事实、时间和计划角色区分', () => {
  it('does not equate a historical or future knowledge state with current authority', () => {
    const source = { id: sourceId, sourceType: 'knowledge_state' };
    for (const temporalStatus of ['historical', 'upcoming']) {
      expect(() =>
        groundSemanticIssue(baseIssue, version, blocks, [{ ...source, temporalStatus }]),
      ).toThrow();
    }
    const result = groundSemanticIssue(baseIssue, version, blocks, [
      { ...source, temporalStatus: 'snapshot' },
    ]);
    expect(result.conflictEvidenceIds).toEqual([sourceId]);
  });

  it('does not promote a plan into a factual incident or an optional scene into a missing requirement', () => {
    expect(() =>
      groundSemanticIssue({ ...baseIssue, type: 'semantic.continuity' }, version, blocks, [
        { id: sourceId, sourceType: 'timeline_event', temporalStatus: 'current' },
      ]),
    ).toThrow();
    const omission = {
      ...baseIssue,
      type: 'semantic.intent_omission',
      logicalBlockId: undefined,
      quote: undefined,
      evidenceIds: [versionId, sourceId],
    };
    const scene = {
      id: sourceId,
      sourceType: 'scene_beat',
      temporalStatus: 'current',
      chapterId,
    };
    expect(() =>
      groundSemanticIssue(omission, version, blocks, [{ ...scene, requiredReviewScene: false }]),
    ).toThrow();
    expect(() =>
      groundSemanticIssue(omission, version, blocks, [
        { ...scene, chapterId: 'different-chapter', requiredReviewScene: true },
      ]),
    ).toThrow();
    expect(
      groundSemanticIssue(omission, version, blocks, [{ ...scene, requiredReviewScene: true }]),
    ).toMatchObject({ rangeHint: null, conflictEvidenceIds: [sourceId] });
  });
  it('grounds a major intent deviation in the exact current plan without converting a plan into world truth', () => {
    const plan = {
      id: sourceId,
      sourceType: 'selected_plan',
      temporalStatus: 'current',
      chapterId,
      requiredReviewScene: true,
    };
    const issue = { ...baseIssue, type: 'semantic.character_motivation' };
    expect(groundSemanticIssue(issue, version, blocks, [plan]).conflictEvidenceIds).toEqual([
      sourceId,
    ]);
    for (const invalidPlan of [
      { ...plan, requiredReviewScene: false },
      { ...plan, chapterId: 'another-chapter' },
      { ...plan, temporalStatus: 'historical' },
    ]) {
      expect(() => groundSemanticIssue(issue, version, blocks, [invalidPlan])).toThrow();
    }
    expect(() =>
      groundSemanticIssue({ ...baseIssue, type: 'semantic.canon' }, version, blocks, [plan]),
    ).toThrow();
  });
});
