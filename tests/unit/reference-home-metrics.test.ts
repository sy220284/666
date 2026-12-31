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
    ).toMatchObject({ pending: null, weeklyOutputs: 360, qualityLabel: '未获取' });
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
    ).toMatchObject({ pending: 6, weeklyOutputs: null, qualityLabel: '待修正' });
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
    ).toMatchObject({ pending: null, weeklyOutputs: null, qualityLabel: '待复查' });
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

describe('首页产出按真实单位分开统计', () => {
  const now = new Date('2026-12-31T09:00:00.000Z');
  const source = {
    now,
    attention: null,
    rhythm: {
      profile: { timeZone: 'Asia/Shanghai' },
      days: [
        { day: '2026-12-28', manualNetCharacters: 200 },
        { day: '2026-12-31', manualNetCharacters: -40 },
      ],
    },
    validation: null,
  };
  it('手写净增保留删除量，已采用建议稿和定稿章数不冒充字数', () => {
    expect(
      calculateReferenceHomeMetrics({
        ...source,
        weeklyJournal: {
          periodStart: '2026-12-27T16:00:00.000Z',
          periodEnd: now.toISOString(),
          generation: { acceptedCandidates: 3 },
          versions: { finalized: 2 },
        },
      }),
    ).toMatchObject({
      weeklyOutputs: 160,
      weeklyAcceptedCandidates: 3,
      weeklyFinalizedChapters: 2,
    });
  });
  it('无产出查询结果时显示未知，不把缺失当成零', () => {
    expect(calculateReferenceHomeMetrics(source)).toMatchObject({
      weeklyOutputs: 160,
      weeklyAcceptedCandidates: null,
      weeklyFinalizedChapters: null,
    });
  });
  it('不把旧周或未来范围的日志聚合计入本周', () => {
    for (const [periodStart, periodEnd] of [
      ['2026-12-20T16:00:00.000Z', now.toISOString()],
      ['2026-12-27T16:00:00.000Z', '2027-01-01T00:00:00.000Z'],
    ] as const) {
      expect(
        calculateReferenceHomeMetrics({
          ...source,
          weeklyJournal: {
            periodStart,
            periodEnd,
            generation: { acceptedCandidates: 9 },
            versions: { finalized: 8 },
          },
        }),
      ).toMatchObject({ weeklyAcceptedCandidates: null, weeklyFinalizedChapters: null });
    }
  });
  it('未检查与获取失败分开，不再使用评估文案', () => {
    expect(calculateReferenceHomeMetrics(source).qualityLabel).toBe('未获取');
    expect(
      calculateReferenceHomeMetrics({ ...source, validation: { batches: [], issues: [] } })
        .qualityLabel,
    ).toBe('待检查');
  });
});
