import { describe, expect, it } from 'vitest';

import { chapterSourceRetrievalHint } from '../../packages/core-service/src/generation-source-resolver.js';

describe('完整骨架的历史召回检索提示', () => {
  it('保留章末和跨节拍的目标，不只截取最前几个场景', () => {
    const hint = chapterSourceRetrievalHint({
      sourceType: 'skeleton_candidate',
      selectedSkeletonCandidateId: '00000000-0000-4000-8000-000000000001',
      structuredPayload: {
        tendency: '悬疑推进',
        endingHook: '遗失信物再次出现',
        risks: [],
        beats: Array.from({ length: 20 }, (_, index) => ({
          beatId: `beat-${index}`,
          order: index + 1,
          event: `事件${index}` + '很长的描述'.repeat(20),
          cause: `原因${index}` + '因果'.repeat(20),
          consequence: `结果${index}`,
          characterIntentions: [{ characterId: 'hero', intention: `动机${index}` }],
          informationReleased: [`线索${index}`],
        })),
      },
    });
    expect(hint.length).toBeLessThanOrEqual(500);
    expect(hint).toContain('遗失信物再次出现');
    expect(hint).toContain('事件0');
    expect(hint).toContain('事件19');
    expect(hint).toContain('原因19');
  });
});
