/* global console */
import assert from 'node:assert/strict';

import {
  latestChecksByName,
  latestReviewStates,
  modeAwareRunState,
  nextPagePath,
  requiredCheckState,
} from '../../scripts/automerge.mjs';
import { bindOpenPull, candidateFromEvent, superseded, validatePullRequestShape } from './single-work-policy.mjs';

const job = (name, conclusion = 'success', steps = []) => ({
  name,
  status: 'completed',
  conclusion,
  steps,
});
const workflow = {
  id: 1,
  status: 'completed',
  conclusion: 'success',
  created_at: '2026-08-03T00:00:00Z',
};

const oldSuccess = {
  id: 1,
  name: 'security',
  status: 'completed',
  conclusion: 'success',
  created_at: '2026-08-03T00:00:00Z',
};
const newPending = {
  ...oldSuccess,
  id: 2,
  status: 'queued',
  conclusion: null,
  created_at: '2026-08-03T00:01:00Z',
};
assert.equal(latestChecksByName([oldSuccess, newPending]).get('security')?.id, 2);
assert.deepEqual(requiredCheckState([oldSuccess, newPending], ['security']), {
  ready: false,
  pending: ['security'],
  failed: [],
});
assert.deepEqual(
  modeAwareRunState('performance', workflow, [
    job('performance', 'success', [
      { name: 'Run performance budgets', status: 'completed', conclusion: 'success' },
    ]),
  ]),
  { ready: true, pending: [], failed: [] },
);
assert.equal(
  nextPagePath('<https://api.github.com/repos/acme/repo/check-runs?page=2>; rel="next"'),
  '/repos/acme/repo/check-runs?page=2',
);
assert.equal(
  latestReviewStates([
    { user: { login: 'alice' }, state: 'CHANGES_REQUESTED' },
    { user: { login: 'alice' }, state: 'APPROVED' },
  ]).get('alice'),
  'APPROVED',
);
assert.deepEqual(validatePullRequestShape({ head: 'work', base: 'main' }), []);
assert.ok(validatePullRequestShape({ head: 'work/task', base: 'main' }).length > 0);

const repo = { full_name: 'owner/book' };
const base = { ref: 'main', repo, sha: 'a'.repeat(40) };
for (const ref of ['work', 'governance']) {
  const head = { ref, repo, sha: 'b'.repeat(40) };
  const pull = { number: 12, state: 'open', head, base };
  assert.throws(() =>
    candidateFromEvent({ action: 'reopened', pull_request: pull }, repo.full_name),
  );
  const run = {
    name: 'Quality',
    path: '.github/workflows/quality.yml',
    event: 'pull_request',
    head_branch: ref,
    head_sha: head.sha,
    head_repository: repo,
    pull_requests: [{ number: pull.number, head, base }],
  };
  const resolve = (changes) =>
    candidateFromEvent({ action: 'requested', workflow_run: { ...run, ...changes } }, repo.full_name);
  const bind = (pulls) => bindOpenPull(resolve({}), pulls, repo.full_name, base.sha);
  assert.equal(superseded(resolve({}), [pull]), false);
  assert.equal(superseded(resolve({}), []), true);
  assert.equal(superseded(resolve({}), [pull, pull]), false);
  assert.equal(superseded(resolve({}), [{ ...pull, number: 20 }]), true);
  assert.throws(() => candidateFromEvent({ action: 'in_progress', workflow_run: run }, repo.full_name));
  assert.deepEqual(bind([pull]), { number: 12, sha: head.sha });
  for (const changes of [
    { event: 'push' },
    { pull_requests: [] },
    { pull_requests: [pull, pull] },
    { pull_requests: [{ ...pull, head: { ...head, sha: 'c'.repeat(40) } }] },
    { pull_requests: [{ ...pull, base: { ...base, ref: 'other' } }] },
    { path: '.github/workflows/fake.yml' },
    { head_branch: 'main' },
    { head_sha: 'bad' },
    { head_repository: { full_name: 'other/book' } },
  ]) assert.throws(() => resolve(changes));
  const newer = { ...base, sha: 'c'.repeat(40) };
  assert.throws(() =>
    bindOpenPull(resolve({}), [{ ...pull, base: newer }], repo.full_name, newer.sha),
  );
  for (const pulls of [
    [],
    [pull, pull],
    [{ ...pull, number: 13 }],
    [{ ...pull, state: 'closed' }],
    [{ ...pull, head: { ...head, sha: 'c'.repeat(40) } }],
    [{ ...pull, base: { ...base, sha: 'c'.repeat(40) } }],
    [{ ...pull, head: { ...head, repo: null } }],
  ]) assert.throws(() => bind(pulls));
}
console.log('PR policy self-test passed.');
