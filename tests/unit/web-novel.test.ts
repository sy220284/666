import { describe, expect, it } from 'vitest';

import { webNovelGuide, webNovelReviewScope } from '../../packages/core-service/src/web-novel.js';

const options = {
  enabled: true,
  reviewOnly: false,
  audience: '慢热',
  methods: {
    opening: true,
    payoff: true,
    pacing: true,
    hook: true,
    repetition: true,
    voice: true,
  },
};

describe('网文方法范围', () => {
  it('开篇只覆盖前三章，按本次任务记录的选择核对返回类别', () => {
    const third = webNovelGuide(options, 'validate', 3)!;
    const fourth = webNovelGuide(options, 'validate', 4)!;
    expect(third.content.methods).toHaveLength(6);
    expect(fourth.content.methods).toHaveLength(5);
    const allowed = webNovelReviewScope([
      { sourceType: 'project_brief', sourceId: fourth.sourceId },
    ]);
    expect(allowed('semantic.opening')).toBe(false);
    expect(allowed('semantic.payoff')).toBe(true);
    expect(allowed('semantic.knowledge')).toBe(true);
    expect(webNovelReviewScope([])('semantic.canon')).toBe(true);
  });

  it('未开启、仅审阅和局部修订不改变写作任务', () => {
    expect(webNovelGuide(undefined, 'validate', 1)).toBeNull();
    expect(webNovelGuide({ ...options, enabled: false }, 'chapter', 1)).toBeNull();
    expect(webNovelGuide({ ...options, reviewOnly: true }, 'skeleton', 1)).toBeNull();
    expect(webNovelGuide(options, 'merge', 1)).toBeNull();
    expect(webNovelGuide(options, 'rewrite', 1)).toBeNull();
    expect(webNovelGuide(options, 'state_extract', 1)).toBeNull();
  });
});
