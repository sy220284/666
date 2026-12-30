/* global console, process */
import assert from 'node:assert/strict';
import { appendFile, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const integrationBranches = new Set(['work', 'governance']);

async function eventPayload() {
  if (!process.env.GITHUB_EVENT_PATH) return {};
  return JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, 'utf8'));
}

export function validatePullRequestShape({ head, base, sameRepository = true }) {
  const errors = [];
  if (!integrationBranches.has(head)) {
    errors.push(`Pull request head must be work or governance, found ${head || '<missing>'}`);
  }
  if (base !== 'main') errors.push(`Pull request base must be main, found ${base || '<missing>'}`);
  if (!sameRepository) errors.push('Pull request head must belong to this repository');
  return errors;
}

export function candidateFromEvent(event, repository) {
  const run = event.workflow_run;
  const pull = event.pull_request;
  if (run) {
    if (
      run.name !== 'Quality' ||
      run.event !== 'pull_request' ||
      run.path !== '.github/workflows/quality.yml' ||
      run.head_repository?.full_name !== repository ||
      event.action !== 'in_progress'
    ) throw new Error('Unexpected Quality event');
  } else if (
    event.action !== 'reopened' ||
    pull?.head?.repo?.full_name !== repository ||
    pull.base?.repo?.full_name !== repository ||
    pull.base?.ref !== 'main'
  ) throw new Error('Unexpected recovery event');
  const head = run ? run.head_branch : pull.head.ref;
  const sha = run ? run.head_sha : pull.head.sha;
  if (!integrationBranches.has(head) || !fullSha(sha)) throw new Error('Invalid integration head');
  if (!run) return { head, sha, number: pull.number };
  const linked = run.pull_requests;
  if (
    !Array.isArray(linked) ||
    linked.length !== 1 ||
    !Number.isSafeInteger(linked[0]?.number) ||
    linked[0].head?.ref !== head ||
    linked[0].head.sha !== sha ||
    linked[0].base?.ref !== 'main' ||
    !fullSha(linked[0].base.sha)
  ) throw new Error('Quality must identify exactly one matching integration PR');
  return { head, sha, number: linked[0].number, baseSha: linked[0].base.sha };
}

function fullSha(value) {
  return typeof value === 'string' && /^[a-f0-9]{40}$/u.test(value);
}

export function bindOpenPull(candidate, pulls, repository, baseSha) {
  if (!Array.isArray(pulls) || pulls.length !== 1) throw new Error('Expected one open integration PR');
  const [pull] = pulls;
  if (
    !Number.isSafeInteger(pull.number) ||
    pull.number < 1 ||
    candidate.number !== pull.number ||
    (candidate.baseSha !== undefined && candidate.baseSha !== baseSha) ||
    pull.state !== 'open' ||
    pull.head?.repo?.full_name !== repository ||
    pull.base?.repo?.full_name !== repository ||
    pull.head?.ref !== candidate.head ||
    pull.head?.sha !== candidate.sha ||
    pull.base?.ref !== 'main' ||
    !fullSha(baseSha) ||
    pull.base.sha !== baseSha
  ) throw new Error('Integration PR changed or no longer matches trusted main');
  return { number: pull.number, sha: candidate.sha };
}

async function resolveBinding(event) {
  const repository = process.env.GITHUB_REPOSITORY;
  const token = process.env.GITHUB_TOKEN;
  if (!repository || !token) throw new Error('Missing trusted workflow environment');
  const candidate = candidateFromEvent(event, repository);
  const owner = repository.split('/')[0];
  const response = await globalThis.fetch(
    `https://api.github.com/repos/${repository}/pulls?state=open&base=main&head=${owner}:${candidate.head}&per_page=100`,
    { headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' } },
  );
  if (!response.ok) throw new Error(`Cannot resolve integration PR: ${response.status}`);
  return bindOpenPull(candidate, await response.json(), repository, process.env.GITHUB_SHA);
}

export async function verifyPublication() {
  const binding = await resolveBinding(await eventPayload());
  if (binding.sha !== process.env.CANDIDATE_SHA || String(binding.number) !== process.env.PR_NUMBER)
    throw new Error('Validation result belongs to a different PR or revision');
}

async function validateOpenPullRequestCount(event) {
  if (!process.env.GITHUB_TOKEN || !process.env.GITHUB_REPOSITORY) return [];
  const [owner, repo] = process.env.GITHUB_REPOSITORY.split('/');
  const head = event.pull_request?.head?.ref ?? process.env.TASK_PR_HEAD_REF ?? process.env.GITHUB_HEAD_REF;
  if (!integrationBranches.has(head)) return [];
  const response = await globalThis.fetch(
    `https://api.github.com/repos/${owner}/${repo}/pulls?state=open&base=main&head=${owner}:${head}&per_page=100`,
    {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
        'X-GitHub-Api-Version': '2022-11-28',
      },
    },
  );
  if (!response.ok) return [`Unable to inspect open ${head} pull requests: ${response.status}`];
  const pulls = await response.json();
  const current = event.pull_request?.number;
  const distinct = pulls.filter((pull) => pull.number !== current);
  return distinct.length > 0 ? [`Another ${head} to main pull request is already open`] : [];
}

async function validate() {
  const event = await eventPayload();
  if (event.workflow_run) {
    await resolveBinding(event);
    return;
  }
  const pull = event.pull_request ?? {};
  const errors = [
    ...validatePullRequestShape({
      head: pull.head?.ref ?? process.env.TASK_PR_HEAD_REF ?? process.env.GITHUB_HEAD_REF,
      base: pull.base?.ref ?? process.env.TASK_BASE_BRANCH,
      sameRepository:
        !pull.head?.repo?.full_name || pull.head.repo.full_name === process.env.GITHUB_REPOSITORY,
    }),
    ...(await validateOpenPullRequestCount(event)),
  ];
  if (errors.length > 0) throw new Error(errors.join('\n'));
  console.log('Integration pull request policy passed for work/governance -> main.');
}

function selfTest() {
  assert.deepEqual(validatePullRequestShape({ head: 'work', base: 'main' }), []);
  assert.deepEqual(validatePullRequestShape({ head: 'governance', base: 'main' }), []);
  assert.ok(validatePullRequestShape({ head: 'work/task', base: 'main' }).length > 0);
  assert.ok(validatePullRequestShape({ head: 'governance/task', base: 'main' }).length > 0);
  assert.ok(validatePullRequestShape({ head: 'work', base: 'release' }).length > 0);
  assert.ok(
    validatePullRequestShape({ head: 'governance', base: 'main', sameRepository: false }).length > 0,
  );
  console.log('Integration pull request policy self-test passed.');
}

const command = process.argv[2] ?? 'validate';
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (command === 'bind') {
    const { sha, number } = await resolveBinding(await eventPayload());
    await appendFile(process.env.GITHUB_OUTPUT, `sha=${sha}\nnumber=${number}\n`);
  } else if (command === 'self-test') selfTest();
  else if (command === 'validate') await validate();
  else throw new Error(`Unknown single-work-policy command: ${command}`);
}
