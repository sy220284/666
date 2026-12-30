import { describe, expect, it } from 'vitest';

import {
  relevantStoryExcerpt,
  storyExcerpt,
} from '../../packages/core-service/src/story-excerpts.js';

describe('chapter evidence', () => {
  it('retains mid-chapter evidence with original paragraph numbers under a fixed budget', () => {
    const blocks = Array.from(
      { length: 100 },
      (_, index) => `第${index}盏灯，${'灯光照亮了回廊'.repeat(15)}。`,
    );
    blocks[49] = '她发现了身世秘密，决定将铜铃交给守门人。';
    const result = storyExcerpt(blocks);
    expect(result).toContain('[段50] 她发现了身世秘密');
    expect(result.length).toBeLessThanOrEqual(2400);
    expect(result.indexOf('[段1]')).toBe(0);
    expect(result.indexOf('[段100]')).toBeGreaterThan(result.indexOf('[段50]'));
  });

  it('extracts a contiguous bounded clue despite repetitive unrelated text', () => {
    const clue = '银羽使终于归还了缺角玉佩。';
    const paragraph = `${'银羽使走路。'.repeat(400)}${clue}${'风。'.repeat(400)}`;
    const excerpt = relevantStoryExcerpt(paragraph, [
      { term: '银羽使', weight: 1 },
      { term: '缺角玉佩', weight: 6 },
    ]);
    expect(paragraph).toContain(excerpt);
    expect(excerpt).toContain(clue);
    expect(excerpt.length).toBeLessThanOrEqual(640);
    expect(relevantStoryExcerpt(paragraph, [], 0)).toBe('');
  });

  it('handles a single long paragraph, duplicate text and empty chapters', () => {
    const result = storyExcerpt(['雨。'.repeat(3000) + '她答应守住秘密。' + '夜。'.repeat(3000)]);
    expect(result).toContain('她答应守住秘密。');
    expect(storyExcerpt(['', '  '])).toBe('');
    expect(storyExcerpt(['风。', '风。'])).toBe('[段1] 风。');
  });
});
