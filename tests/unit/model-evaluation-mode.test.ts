import { describe, expect, it } from 'vitest';
import { selectChapterOutputMode } from '../../packages/prompts/src/mode-policy.js';
import type { ModelSupportProfile } from '@worldforge/contracts';

const profile: ModelSupportProfile = {
  providerId: 'sample-provider',
  model: 'sample-model',
  taskType: 'chapter',
  promptId: 'worldforge.chapter',
  promptVersion: 2,
  status: 'limited',
  fixtureSetVersion: 'chapter-adaptation-v1',
  evaluatedAt: '2026-12-30T12:00:00.000Z',
  metrics: {
    structuredSchemaRate: 1,
    protocolSampleCount: 6,
    protocolFixtureCount: 6,
    protocolContentPassRate: 1,
    protocolEvidenceVersion: 1,
    independentQualityEvaluated: 0,
  },
  limitations: ['仅完成内置试写适配；长篇创作质量尚未独立评估。'],
};
const decide = (candidate: ModelSupportProfile) =>
  selectChapterOutputMode({
    preferStructured: true,
    promptId: 'worldforge.chapter',
    promptVersion: 2,
    profile: candidate,
  });
describe('chapter adaptation evidence', () => {
  it('uses structured prose after a complete multi-scene protocol suite without claiming quality verified', () => {
    expect(decide(profile).mode).toBe('structured');
    expect(profile.status).toBe('limited');
  });
  it.each([
    { protocolSampleCount: 1 },
    { protocolFixtureCount: 1 },
    { structuredSchemaRate: 0.99 },
    { protocolContentPassRate: 0 },
    { protocolEvidenceVersion: 0 },
  ])('keeps text fallback for incomplete protocol evidence %j', (metrics) => {
    expect(decide({ ...profile, metrics: { ...profile.metrics, ...metrics } }).mode).toBe('text');
  });
  it('rejects another suite or prompt version', () => {
    expect(decide({ ...profile, fixtureSetVersion: 'connection-probe' }).mode).toBe('text');
    expect(decide({ ...profile, promptVersion: 1 }).mode).toBe('text');
  });
});
