import { execFileSync } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { validateBranchPlan } from './ci-policy.mjs';
import {
  assertEvidenceHead,
  changedEvidenceTasks,
  validateTaskEvidence,
} from './evidence-policy.mjs';

const fullSha = /^[a-f0-9]{40}$/u;
const taskMarkerPattern = /<!--\s*worldforge-task:\s*(M\d+-\d{2})\s*-->/iu;

function git(args, repositoryRoot = process.cwd()) {
  return execFileSync('git', args, {
    cwd: repositoryRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

export function taskIdFromPullBody(body) {
  return taskMarkerPattern.exec(body ?? '')?.[1]?.toUpperCase() ?? null;
}

// Archived markers have no effect on acceptance. The headings establish the
// current PR's requested outcome, acceptance criteria and verification plan.
const sectionNames = {
  requirements: /^(?:需求(?:与目标|说明)?|目标|改进目标|Requirements?)$/iu,
  acceptance: /^(?:验收(?:标准|条件|要求)?|验收与风险|Acceptance(?: criteria)?)$/iu,
  evidence:
    /^(?:验证(?:证据|结果|与证据|记录)?|测试(?:与验证|结果|证据)?|Evidence|Verification)$/iu,
};
function nonPlaceholder(text) {
  return text.split(/\r?\n/u).some((line) => {
    const value = line.replace(/^\s*(?:[-*]\s+|\d+\.\s+)?(?:\[[ xX]\]\s*)?/u, '').trim();
    return (
      value.length >= 8 &&
      !/^(?:待填写|待补充|TODO|TBD|N\/A|不适用|无|通过|全部通过|测试通过|CI通过|验证通过|待验证|待测试)[。.!！\s]*$/iu.test(
        value,
      )
    );
  });
}
export function parsePullEvidence(body) {
  const sections = {};
  let current;
  for (const line of String(body ?? '')
    .replace(/<!--[\s\S]*?-->/gu, '')
    .split(/\r?\n/u)) {
    const heading = /^#{1,6}\s+(.+?)\s*$/u.exec(line);
    if (heading) {
      current = Object.keys(sectionNames).find((key) => sectionNames[key].test(heading[1].trim()));
      if (current) sections[current] ??= [];
    } else if (current) sections[current].push(line);
  }
  return Object.fromEntries(Object.entries(sections).map(([k, v]) => [k, v.join('\n').trim()]));
}
export function assertPullEvidence(body) {
  const sections = parsePullEvidence(body);
  for (const [key, label] of Object.entries({
    requirements: '需求',
    acceptance: '验收标准',
    evidence: '验证证据',
  })) {
    if (!nonPlaceholder(sections[key] ?? ''))
      throw new Error(
        `PR ${label} is missing or placeholder-only; provide concrete content under its heading`,
      );
  }
  if (
    !/(?:\b(?:pnpm|npm|node|vitest|playwright|git|cargo|pytest|python)\s+[^\n]+|https:\/\/github\.com\/[^\s]+\/actions\/runs\/\d+)/iu.test(
      sections.evidence,
    )
  )
    throw new Error(
      'PR verification evidence must identify a concrete command or a GitHub Actions run',
    );
  return sections;
}
export async function verifyCurrentPrEvidence({
  repositoryRoot = process.cwd(),
  baseSha,
  headSha,
  headRef,
  pullBody,
  final = false,
}) {
  if (!fullSha.test(baseSha ?? '')) throw new Error('EVIDENCE_BASE_SHA must be the PR base SHA');
  assertEvidenceHead(headSha, repositoryRoot);
  // PR base must be in the checked-out integration history. This also prevents
  // auditing a fabricated empty diff or stale branch instead of the actual PR.
  git(['merge-base', '--is-ancestor', baseSha, headSha], repositoryRoot);
  const files = git(['diff', '--no-renames', '--name-only', '-z', baseSha, headSha], repositoryRoot)
    .split('\0')
    .filter(Boolean);
  const plan = validateBranchPlan(headRef, files);
  if (!plan.ok) throw new Error(plan.violations.join('\n'));
  if (final) assertPullEvidence(pullBody);
  for (const taskId of changedEvidenceTasks(files)) {
    // Existing current PRs may retain their historical-format attachments.
    // Verify their content/provenance, never infer a task status or require a Runtime.
    await validateTaskEvidence(taskId, repositoryRoot, {
      expectedHead: headSha,
      archiveOnly: true,
    });
  }
  console.log(
    `PR evidence checked for ${headRef} ${baseSha}..${headSha} (${files.length} changed paths, ${final ? 'Ready' : 'Draft diagnostic'}). Engineering results remain the real four-gate authority.`,
  );
  return files;
}
export async function validateLaneAuthorization(repositoryRoot = process.cwd()) {
  const policy = JSON.parse(
    await readFile(`${repositoryRoot}/docs/tasks/TASK_AUTHORIZATION.json`, 'utf8'),
  );
  const expected = {
    schemaVersion: 2,
    mode: 'single-work-pr',
    baseBranch: 'main',
    workBranch: 'work',
    governanceBranch: 'governance',
    allowDirectMainCommits: false,
    allowAdditionalBranches: false,
    maxOpenWorkPullRequests: 1,
    maxOpenGovernancePullRequests: 1,
    mainWriteMode: 'serialized',
    mergeMethod: 'squash',
    verificationClosure: 'main-status',
    workSynchronization: 'verified-reset',
    governanceSynchronization: 'verified-reset',
  };
  for (const [key, value] of Object.entries(expected)) {
    if (policy[key] !== value) throw new Error(`Integration authorization mismatch: ${key}`);
  }
  return policy;
}
async function auditArchives() {
  const entries = await readdir('docs/test-evidence', { withFileTypes: true });
  let passed = 0;
  const failures = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^M\d+-\d{2}$/u.test(entry.name)) continue;
    try {
      await validateTaskEvidence(entry.name, process.cwd(), { archiveOnly: true });
      passed++;
    } catch (error) {
      failures.push(`${entry.name}: ${error.message}`);
    }
  }
  console.log(
    JSON.stringify({ archivePackagesPassed: passed, archiveDiagnostics: failures }, null, 2),
  );
  // Archive reports are read-only diagnostics, not product acceptance results.
  if (failures.length)
    console.warn('Historical archive discrepancies retained; no status was rewritten.');
}
async function main() {
  const command = process.argv[2];
  if (command === 'validate-lanes') {
    await validateLaneAuthorization();
    return;
  }
  if (command === 'audit-archive') {
    await auditArchives();
    return;
  }
  if (command !== 'verify-pr' && command !== 'scripts/evidence-policy.mjs')
    throw new Error('Expected verify-pr, validate-lanes or audit-archive');
  await verifyCurrentPrEvidence({
    baseSha: process.env.EVIDENCE_BASE_SHA ?? process.env.TASK_BASE_REF,
    headSha: process.env.EVIDENCE_HEAD_SHA,
    headRef: process.env.EVIDENCE_PR_HEAD_REF ?? process.env.GITHUB_HEAD_REF,
    pullBody: process.env.EVIDENCE_PR_BODY,
    final: /^(?:1|true)$/iu.test(process.env.EVIDENCE_FINAL ?? ''),
  });
}
if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
