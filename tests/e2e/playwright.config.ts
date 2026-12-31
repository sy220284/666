import { defineConfig } from '@playwright/test';

// File boundaries preserve the single-worker Electron lifecycle. Durations sampled on PR 438.
const groups = [
  ['electron-shell.spec.ts'],
  [
    'm1-deferred-acceptance.spec.ts',
    'unreadable-project-recovery.spec.ts',
    'project-planning.spec.ts',
    'candidate-preview.spec.ts',
    'm8-07-chinese-experience.spec.ts',
    'long-chapter-performance.spec.ts',
    'scene-beat.spec.ts',
    'daily-writing-ui-refinement.spec.ts',
    'state-proposal-valid-until.spec.ts',
    'candidate-action.spec.ts',
    'state-proposal-workflow.spec.ts',
    'continuity-ledger.spec.ts',
    'narrative-planning-ledger.spec.ts',
  ],
  [
    'visual-regression.spec.ts',
    'structure-recovery.spec.ts',
    'accessibility.spec.ts',
    'workbench-navigation-experience.spec.ts',
    'reference-shell-navigation.spec.ts',
    'm1-09-import-export.spec.ts',
    'candidate-undo.spec.ts',
    'm8-04-author-experience.spec.ts',
    'continuation-panel-race.spec.ts',
    'm11-07-longform-ai.spec.ts',
    'candidate-protection.spec.ts',
    'writing-focus-assistance.spec.ts',
    'provider-settings.spec.ts',
  ],
];
const shard = process.env.WORLDFORGE_QUALITY_SHARD;
if (shard !== undefined && !/^[123]$/u.test(shard)) throw new Error('Invalid Quality shard');
const testMatch = shard === undefined ? groups.flat() : groups[Number(shard) - 1];
if (!testMatch?.length) throw new Error('Empty Quality shard');

export default defineConfig({
  testDir: '.',
  testMatch,
  fullyParallel: false,
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  retries: 0,
  reporter: 'line',
  outputDir: process.env.WORLDFORGE_E2E_OUTPUT_DIR ?? 'test-results/electron',
  use: { trace: 'retain-on-failure', screenshot: 'only-on-failure' },
});
