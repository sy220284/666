import { describe, expect, it } from 'vitest';

import {
  calculateReferenceHomeMetrics,
  weekStartInZone,
} from '../../apps/desktop/renderer/src/app/reference-home-metrics.js';

describe('首页统计使用当前作品事实', () => {
  it('以作品时区的周一为起点，只累计本周净字数', () => {
    const now = new Date('2026-12-27T17:00:00.000Z');
    expect(weekStartInZone(now, 'Asia/Shanghai')).toBe('2026-12-28');
    expect(
      calculateReferenceHomeMetrics({
        now,
        attention: null,
        rhythm: {
          profile: { timeZone: 'Asia/Shanghai' },
          days: [
            { day: '2026-12-27', manualNetCharacters: 900 },
            { day: '2026-12-28', manualNetCharacters: 360 },
            { day: '2026-12-29', manualNetCharacters: 800 },
          ],
        },
        validation: null,
      }),
    ).toEqual({ pending: null, weeklyOutputs: 360, qualityLabel: '待评估' });
  });

  it('实际待处理总数和检查状态不冒充质量评分', () => {
    expect(
      calculateReferenceHomeMetrics({
        now: new Date(),
        rhythm: null,
        attention: {
          pendingCandidateCount: 2,
          pendingProposalCount: 1,
          openValidationCount: 3,
          unavailableSources: [],
        },
        validation: {
          batches: [{ anchorFreshness: 'current', semanticFreshness: 'current' }],
          issues: [{ status: 'open' }],
        },
      }),
    ).toEqual({ pending: 6, weeklyOutputs: null, qualityLabel: '待修正' });
  });

  it('未取得数据/检查已过期不能显示为全部正常', () => {
    expect(
      calculateReferenceHomeMetrics({
        now: new Date(),
        rhythm: null,
        attention: {
          pendingCandidateCount: 2,
          pendingProposalCount: 1,
          openValidationCount: 3,
          unavailableSources: ['validation'],
        },
        validation: {
          batches: [{ anchorFreshness: 'stale', semanticFreshness: 'current' }],
          issues: [],
        },
      }),
    ).toEqual({ pending: null, weeklyOutputs: null, qualityLabel: '待复查' });
  });

  it('完成的真实检查仅显示已检查，不声称完美', () => {
    expect(
      calculateReferenceHomeMetrics({
        now: new Date(),
        rhythm: null,
        attention: null,
        validation: {
          batches: [{ anchorFreshness: 'current', semanticFreshness: 'current' }],
          issues: [],
        },
      }).qualityLabel,
    ).toBe('已检查');
  });
});
