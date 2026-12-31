import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import {
  planRefresh,
  trustedMainVerification,
} from '../../.github/governance/toolchain-refresh-plan.mjs';

const sha = 'a'.repeat(40);
const previous = 'b'.repeat(40);
const repo = 'sy220284/666';
const now = Date.parse('2027-01-01T00:00:00Z');
const verified = {
  conclusion: 'success',
  event: 'workflow_dispatch',
  path: '.github/workflows/main-verification.yml',
  head_branch: 'main',
  head_sha: sha,
  head_repository: { full_name: repo },
  actor: { login: 'github-actions[bot]' },
};
const authority = JSON.parse(readFileSync('docs/process/CURRENT_WORKSPACE_TOOLCHAIN.json', 'utf8'));
const run = { id: 7, head_sha: previous, head_branch: 'main', conclusion: 'success' };
const artifact = (name: string) => ({
  name,
  expired: false,
  size_in_bytes: 1,
  expires_at: '2027-01-10T00:00:00Z',
  digest: 'sha256:' + 'f'.repeat(64),
  workflow_run: { id: 7, head_sha: previous, head_branch: 'main' },
});
const artifacts = [
  artifact('worldforge-toolchain-quality-Linux-X64-' + previous),
  artifact('worldforge-workspace-bootstrap-Linux-X64-' + previous),
];
const input = () => ({
  authority,
  sha,
  now,
  runs: [run],
  getArtifacts: async () => artifacts,
  inputsMatch: () => true,
});
describe('verified main snapshot renewal', () => {
  it('accepts only the exact successful bot-dispatched revision on the same repository', () => {
    expect(trustedMainVerification(verified, repo, sha)).toBe(true);
    for (const change of [
      { conclusion: 'failure' },
      { event: 'pull_request' },
      { path: '.github/workflows/other.yml' },
      { head_branch: 'work' },
      { head_sha: previous },
      { head_repository: { full_name: 'fork/666' } },
      { actor: { login: 'not-the-controlled-merge-bot' } },
    ])
      expect(trustedMainVerification({ ...verified, ...change }, repo, sha)).toBe(false);
  });
  it('reuses a complete current input-equivalent verified snapshot, ignoring successful skip runs', async () => {
    expect(
      await planRefresh({
        ...input(),
        runs: [{ ...run, id: 8 }, run],
        getArtifacts: async (id: number) => (id === 8 ? [] : artifacts),
      }),
    ).toMatchObject({ refresh: false, sourceSha: previous });
  });
  it('refreshes when dependency inputs changed or prior evidence is missing, incomplete, expired or malformed', async () => {
    for (const candidate of [
      { ...input(), inputsMatch: () => false },
      { ...input(), runs: [] },
      { ...input(), getArtifacts: async () => artifacts.slice(0, 1) },
      { ...input(), getArtifacts: async () => artifacts.map((a) => ({ ...a, expired: true })) },
      {
        ...input(),
        getArtifacts: async () =>
          artifacts.map((a) => ({ ...a, expires_at: '2026-12-31T00:00:00Z' })),
      },
      { ...input(), getArtifacts: async () => artifacts.map((a) => ({ ...a, digest: '' })) },
      {
        ...input(),
        getArtifacts: async () =>
          artifacts.map((a) => ({ ...a, workflow_run: { ...a.workflow_run, head_sha: sha } })),
      },
      {
        ...input(),
        inputsMatch: () => {
          throw Error('unknown ancestry');
        },
      },
      {
        ...input(),
        getArtifacts: async () => {
          throw Error('API unavailable');
        },
      },
    ])
      expect(await planRefresh(candidate)).toMatchObject({ refresh: true });
  });
  it('wires the verified-main event and existing exporters without adding repository write permission', () => {
    const workflow = parse(readFileSync(authority.maintenanceWorkflow, 'utf8'));
    expect(workflow.on.workflow_run).toEqual({
      workflows: ['Main Verification'],
      types: ['completed'],
      branches: ['main'],
    });
    expect(workflow.permissions).toEqual({ contents: 'read' });
    expect(workflow.jobs.policy.permissions).toEqual({ contents: 'read', actions: 'read' });
    for (const name of ['refresh-toolchain', 'refresh-workspace', 'refresh-host-capabilities']) {
      expect(workflow.jobs[name].needs).toBe('policy');
      expect(workflow.jobs[name].if).toContain("needs.policy.outputs.refresh == 'true'");
    }
    expect(workflow.jobs['refresh-workspace'].with.source_sha).toBe('${{ github.sha }}');
    expect(workflow.jobs['refresh-toolchain'].with.source_sha).toBe('${{ github.sha }}');
  });
});
