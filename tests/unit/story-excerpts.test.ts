import { describe, expect, it } from 'vitest';

import { storyExcerpt } from '../../packages/core-service/src/story-excerpts.js';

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

  it('handles a single long paragraph, duplicate text and empty chapters', () => {
    const result = storyExcerpt(['雨。'.repeat(3000) + '她答应守住秘密。' + '夜。'.repeat(3000)]);
    expect(result).toContain('她答应守住秘密。');
    expect(storyExcerpt(['', '  '])).toBe('');
    expect(storyExcerpt(['风。', '风。'])).toBe('[段1] 风。');
  });
});
