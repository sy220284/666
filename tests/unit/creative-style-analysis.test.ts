import { describe, expect, it } from 'vitest';

import {
  hasSufficientStyleText,
  measureStyle,
  styleDeviations,
  summarizeStyle,
} from '../../packages/core-service/src/style-analysis.js';

const prose = (text: string) => [{ text, blockType: 'paragraph' }];

const firstPerson = [
  '我把木盒放在桌面，随后我走到敞开的窗前看雨。',
  '我看见远处的灯光，然而我仍然留在原地没有动。',
  '我从纸袋拿出苹果，所以我认真地擦干了水滴。',
  '我听见门外的铃声，于是我慢慢地走下了楼梯。',
  '我打开那扇木门，但是我并没有见到等待的人。',
  '我觉得晚风太冷，因此我把手中的长巾围起来。',
  '我拿着书本回来，不过我没有打扰正在读书的人。',
].join('');

const thirdPerson = firstPerson.replaceAll('我', '她');

describe('author-sampled style features', () => {
  it('distinguishes equal-length prose with different narrator markers', () => {
    const first = measureStyle(prose(firstPerson));
    const third = measureStyle(prose(thirdPerson));
    expect(first.averageSentenceCharacters).toBe(third.averageSentenceCharacters);
    expect(first.averageParagraphCharacters).toBe(third.averageParagraphCharacters);
    expect(first.dialogueRatio).toBe(third.dialogueRatio);
    expect(hasSufficientStyleText(first)).toBe(true);
    expect(styleDeviations(third, first).map((entry) => entry.metric)).toEqual([
      'firstPersonMarkerRatio',
      'thirdPersonMarkerRatio',
    ]);
  });

  it('counts dialogue inside narrative blocks and excludes spoken pronouns from narration', () => {
    const metrics = measureStyle([
      { text: '章名', blockType: 'heading' },
      { text: '她转过头说道：“我来啦！”', blockType: 'paragraph' },
      { text: '我终于到了。', blockType: 'dialogue' },
      { text: '***', blockType: 'separator' },
    ]);
    expect(metrics.dialogueRatio).toBeGreaterThan(0.5);
    expect(metrics.firstPersonMarkerRatio).toBe(0);
    expect(metrics.thirdPersonMarkerRatio).toBeGreaterThan(0);
    expect(metrics.dialogueAttributionRatio).toBe(0.5);
  });

  it('permits the observed range across contrasting scene types rather than forcing the mean', () => {
    const quiet = measureStyle(prose(firstPerson));
    const action = measureStyle(prose('推门！撞倒！闪开！现在！跑啊！再快！'.repeat(10)));
    const baseline = summarizeStyle([quiet, action])!;
    expect(styleDeviations(action, baseline, [quiet, action])).toEqual([]);
    expect(styleDeviations(quiet, baseline, [quiet, action])).toEqual([]);
    expect(styleDeviations(action, quiet, [quiet]).length).toBeGreaterThan(0);
  });

  it('rejects a short or punctuation-only input as an insufficient comparison sample', () => {
    expect(hasSufficientStyleText(measureStyle(prose('我回来啦！')))).toBe(false);
    expect(hasSufficientStyleText(measureStyle(prose('！'.repeat(500))))).toBe(false);
    expect(hasSufficientStyleText(measureStyle([]))).toBe(false);
    expect(summarizeStyle([])).toBeNull();
  });
});
