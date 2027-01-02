import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { parseReleaseVersion } from './release-acceptance.mjs';

export function stableIncrease(previous, current) {
  parseReleaseVersion(previous);
  parseReleaseVersion(current);
  if (/[-+]/u.test(current)) return false;
  const before = previous.split(/[-+]/u)[0].split('.').map(BigInt);
  const after = current.split('.').map(BigInt);
  for (const [i, part] of after.entries()) {
    if (part !== before[i]) return part > before[i];
  }
  return previous.split('+')[0].includes('-');
}

function run(command, ...args) {
  return execFileSync(command, args, { encoding: 'utf8' }).trim();
}

export function requestRelease(sha, execute = run) {
  if (execute('git', 'rev-parse', 'HEAD') !== sha) throw new Error('Release checkout mismatch');
  const versionAt = (ref) => JSON.parse(execute('git', 'show', ref + ':package.json')).version;
  const version = versionAt('HEAD');
  if (!stableIncrease(versionAt('HEAD^'), version)) return 'No stable version increase';
  const api = (path) => JSON.parse(execute('gh', 'api', 'repos/{owner}/{repo}/' + path));
  if (api('git/ref/heads/main').object.sha !== sha) return 'Superseded revision';
  const status = api('commits/' + sha + '/status').statuses;
  if (!status.some((s) => s.context === 'main-verification' && s.state === 'success'))
    throw new Error('Missing main verification');
  if (
    status.some(
      (s) => s.context === 'release-' + version && ['pending', 'success'].includes(s.state),
    )
  )
    return 'Already requested';
  const tag = 'tags/v' + version;
  if (api('git/matching-refs/' + tag).some((item) => item.ref === 'refs/' + tag))
    return 'Existing tag';
  execute(
    'gh',
    'workflow',
    'run',
    'release.yml',
    '--ref',
    'main',
    '-f',
    'version=' + version,
    '-f',
    'release_kind=stable',
    '-f',
    'expected_sha=' + sha,
  );
  return 'Requested stable release ' + version;
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  console.log(requestRelease(process.env.GITHUB_SHA));
