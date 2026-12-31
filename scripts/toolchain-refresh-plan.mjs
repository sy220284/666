/* global AbortSignal, fetch */
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const fullSha = /^[a-f0-9]{40}$/u;
const digest = /^sha256:[a-f0-9]{64}$/u;

export function trustedMainVerificationDispatch(event, repository, sha, actor, ref) {
  return (
    !!event &&
    fullSha.test(sha) &&
    event.inputs?.mode === 'verified-main' &&
    event.inputs?.source_sha === sha &&
    ref === 'refs/heads/main' &&
    event.repository?.full_name === repository &&
    event.sender?.login === 'github-actions[bot]' &&
    actor === 'github-actions[bot]'
  );
}

export async function planRefresh({ authority, sha, now, runs, getArtifacts, inputsMatch }) {
  if (!fullSha.test(sha)) throw new Error('Invalid current main SHA');
  try {
    for (const run of runs.slice(0, 20)) {
      const sourceSha = run.head_sha;
      if (run.conclusion !== 'success' || run.head_branch !== 'main' || !fullSha.test(sourceSha))
        continue;
      const names = [
        authority.artifactName
          .replace('{profile}', authority.maintenanceProfile)
          .replace('{os}', 'Linux')
          .replace('{arch}', 'X64')
          .replace('{sourceSha}', sourceSha),
        authority.workspaceBootstrapArtifactName.replace('{sourceSha}', sourceSha),
      ];
      const artifacts = await getArtifacts(run.id);
      if (
        !names.every((name) =>
          artifacts.some(
            (a) =>
              a.name === name &&
              a.expired === false &&
              a.size_in_bytes > 0 &&
              digest.test(a.digest) &&
              Date.parse(a.expires_at) > now &&
              a.workflow_run?.id === run.id &&
              a.workflow_run?.head_sha === sourceSha &&
              a.workflow_run?.head_branch === 'main',
          ),
        )
      )
        continue;
      if (inputsMatch(sourceSha, sha, authority.maintenancePushPaths))
        return { refresh: false, sourceSha, reason: 'verified artifacts remain compatible' };
      return { refresh: true, reason: 'governed snapshot inputs changed' };
    }
  } catch {
    return { refresh: true, reason: 'previous snapshot evidence unavailable' };
  }
  return { refresh: true, reason: 'no complete unexpired snapshot found' };
}

function inputsMatch(base, sha, paths) {
  if (!Array.isArray(paths) || paths.length === 0) throw new Error('Missing input authority');
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', base, sha]);
    execFileSync('git', ['diff', '--quiet', base, sha, '--', ...paths]);
    return true;
  } catch {
    return false;
  }
}

async function main() {
  const {
    GITHUB_EVENT_NAME: eventName,
    GITHUB_EVENT_PATH: eventPath,
    GITHUB_SHA: sha,
    GITHUB_ACTOR: actor,
    GITHUB_REF: ref,
    GITHUB_REPOSITORY: repository,
    GITHUB_API_URL: api,
    GITHUB_TOKEN: token,
    GITHUB_OUTPUT: output,
  } = process.env;
  let result = { refresh: true, reason: 'normal snapshot maintenance trigger' };
  const event =
    eventName === 'workflow_dispatch' ? JSON.parse(readFileSync(eventPath, 'utf8')) : null;
  if (event?.inputs?.mode === 'verified-main') {
    if (!trustedMainVerificationDispatch(event, repository, sha, actor, ref))
      throw new Error('Untrusted or stale Main Verification trigger');
    const authority = JSON.parse(
      readFileSync('docs/process/CURRENT_WORKSPACE_TOOLCHAIN.json', 'utf8'),
    );
    const get = async (endpoint) => {
      const response = await fetch(`${api}/repos/${repository}/actions/${endpoint}`, {
        headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) throw new Error(`Snapshot metadata unavailable (${response.status})`);
      return response.json();
    };
    try {
      const workflow = authority.maintenanceWorkflow.split('/').at(-1);
      const history = await get(
        `workflows/${workflow}/runs?branch=main&status=success&per_page=20`,
      );
      result = await planRefresh({
        authority,
        sha,
        now: Date.now(),
        runs: history.workflow_runs,
        inputsMatch,
        getArtifacts: async (id) => (await get(`runs/${id}/artifacts?per_page=100`)).artifacts,
      });
    } catch {
      result = { refresh: true, reason: 'maintenance history unavailable' };
    }
  }
  console.log(`Snapshot maintenance: refresh=${result.refresh}; ${result.reason}`);
  appendFileSync(output, `refresh=${result.refresh}\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
