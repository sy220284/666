import { expect, it } from 'vitest';
import { outputLimit, retrievalHint } from '../../packages/core-service/src/generation-limits.js';

it('rounds odd character targets and bounds output tokens', () => {
  expect(outputLimit(3001 * 1.5)).toBe(4502);
  expect(outputLimit(100)).toBe(512);
  expect(outputLimit(2000000)).toBe(1000000);
});

it('keeps search hints valid at the UTF-16 boundary', () => {
  expect(retrievalHint('云'.repeat(499) + '🌙')).toBe('云'.repeat(499));
  expect(retrievalHint(' 夜雨   铜铃 ')).toBe('夜雨 铜铃');
  expect(retrievalHint('甲'.repeat(32768))).toHaveLength(500);
});
