import { describe, it, expect } from 'vitest';
import { reviewText } from '../../apps/desktop/renderer/src/features/writing/manuscript-review.js';
describe('当前稿本地核对', () => {
  it('按编辑位置定位，跨段配对，保留锁定标记', () => {
    const items = reviewText([
      { from: 1, text: '“甲', locked: false },
      { from: 5, text: '乙”', locked: false },
      { from: 9, text: '乙”', locked: true },
    ]);
    expect(items.map((item) => item.from)).toEqual([9, 10]);
    expect(items.every((item) => item.locked)).toBe(true);
  });
  it('保留中文和表情，分开预览缩进和字母数字转换', () => {
    const lines = [{ from: 3, text: '  甲Ａ２🌸  ', locked: false }];
    expect(reviewText(lines, 'width')[0]?.after).toBe('  甲A2🌸  ');
    expect(reviewText(lines, 'indent')[0]?.after).toBe('　　甲Ａ２🌸');
    expect(reviewText(lines, 'trim')[0]?.after).toBe('甲Ａ２🌸');
    expect(reviewText(lines)[0]?.from).toBe(10);
  });
});

it('空段隔开重复内容，纯空白段仍能定位隐藏字符且排版不改空段', () => {
  const lines = [
    { from: 1, text: '相同', locked: false },
    { from: 5, text: '', locked: false },
    { from: 7, text: '相同', locked: false },
    { from: 11, text: '\ufeff  ', locked: true },
  ];
  expect(reviewText(lines).map(({ from, to, locked }) => [from, to, locked])).toEqual([
    [11, 12, true],
    [12, 14, true],
  ]);
  expect(reviewText(lines, 'trim')).toEqual([]);
});
