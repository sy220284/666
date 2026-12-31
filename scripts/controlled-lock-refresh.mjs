/**
 * Trusted-maintenance entry only. The candidate is read as Git data, not executed.
 * No ref writes, no candidate scripts, no dependency resolution in source checkout.
 */
import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile, copyFile, realpath } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { isDeepStrictEqual } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const shaPattern = /^[a-f0-9]{40}$/u;
const digestPattern = /^[a-f0-9]{64}$/u;
const packageName = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u;
const exactVersion = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u;
const dependencyKeys = new Set([
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
]);
const manifestPath =
  /^(?:package\.json|pnpm-workspace\.yaml|(?:apps\/desktop(?:\/[a-z0-9_-]+)?|packages\/[a-z0-9_-]+)\/package\.json)$/u;
const authorityPath = 'docs/process/CURRENT_WORKSPACE_TOOLCHAIN.json';
const lockPath = 'pnpm-lock.yaml';

export function hash(content) {
  return createHash('sha256').update(content).digest('hex');
}
function git(args, cwd, encoding = 'utf8') {
  return execFileSync('git', args, {
    cwd,
    encoding,
    maxBuffer: 16 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}
function assertSha(value, label) {
  if (!shaPattern.test(value ?? '')) throw new Error(`Invalid ${label} SHA`);
}
function fileAt(commit, file, cwd) {
  const type = git(['ls-tree', commit, '--', file], cwd).trim();
  if (!/^100(?:644|755) blob [a-f0-9]{40}\t/u.test(type)) {
    throw new Error(`Missing or non-regular committed input: ${file}`);
  }
  return git(['show', `${commit}:${file}`], cwd, 'buffer');
}
function manifestFiles(commit, cwd) {
  const paths = git(['ls-tree', '-r', '--name-only', '-z', commit], cwd)
    .split('\0')
    .filter(Boolean);
  // Match only the trusted workspace globs, not arbitrary product documentation/fixtures.
  const candidate = paths.filter(
    (file) =>
      file === 'pnpm-workspace.yaml' ||
      file === 'package.json' ||
      /^(?:apps\/desktop(?:\/[^/]+)?|packages\/[^/]+)\/package\.json$/u.test(file),
  );
  for (const file of candidate) {
    if (!manifestPath.test(file)) throw new Error(`Unexpected workspace manifest: ${file}`);
  }
  return candidate.sort();
}
export function readManifestSet(commit, cwd = process.cwd()) {
  assertSha(commit, 'source');
  const files = manifestFiles(commit, cwd);
  if (!files.includes('package.json') || !files.includes('pnpm-workspace.yaml')) {
    throw new Error('Root manifest/workspace config is missing');
  }
  const contents = new Map(files.map((file) => [file, fileAt(commit, file, cwd)]));
  const entries = [...contents].map(([file, data]) => ({
    path: file,
    sha256: hash(data),
    bytes: data.length,
  }));
  return { contents, entries, sha256: hash(JSON.stringify(entries)) };
}
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, canonical(v)]),
    );
  return value;
}
function same(a, b) {
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}
function rest(manifest) {
  return Object.fromEntries(
    Object.entries(manifest).filter(([key]) => !dependencyKeys.has(key) && key !== 'scripts'),
  );
}
function validWorkspaceDependency(section, name, spec) {
  if (!exactVersion.test(spec)) return false;
  if (packageName.test(name)) return true;
  // This single parent-scoped override was reviewed in the Dec 31 toolchain migration.
  // Only the exact tested ASAR/glob pair is accepted; no arbitrary hierarchy is admitted.
  if (section === 'overrides' && name === '@electron/asar>glob') return spec === '15.0.20';
  // Other pnpm overrides may target one major only, never a broader range or hierarchy.
  // This permits safe transitive patches without migrating another installed major.
  if (section !== 'overrides') return false;
  const selector = /^(.+)@(0|[1-9]\d*)$/u.exec(name);
  if (!selector || !packageName.test(selector[1])) return false;
  const version =
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u.exec(
      spec,
    );
  return version !== null && version[1] === selector[2];
}
function parseWorkspace(text) {
  // Only the canonical exact-version override/catalog sections may change.
  // Everything else, including resolution settings, must be identical to trusted main.
  const rows = text.split(/\r?\n/u);
  const stable = [];
  const maps = { overrides: {}, catalog: {} };
  const seen = new Set();
  let section = null;
  for (const row of rows) {
    if (/^(?:overrides|catalog):\s*$/u.test(row)) {
      section = row.split(':')[0];
      if (seen.has(section)) throw new Error(`Repeated workspace section: ${section}`);
      seen.add(section);
      stable.push(`${section}:`);
      continue;
    }
    if (section && /^\s*$/u.test(row)) continue;
    if (section && /^\s/u.test(row)) {
      const entry = /^ {2}(['"]?)([^'"\s:]+)\1:\s*(['"]?)([^'"\s]+)\3\s*$/u.exec(row);
      if (
        !entry ||
        !validWorkspaceDependency(section, entry[2], entry[4]) ||
        Object.hasOwn(maps[section], entry[2])
      )
        throw new Error(`Unsafe workspace ${section} declaration: ${row}`);
      maps[section][entry[2]] = entry[4];
      continue;
    }
    section = null;
    stable.push(row);
  }
  return { stable: stable.filter((row) => row.trim() !== '').join('\n'), ...maps };
}
export function validateManifestChanges(base, source) {
  if (!same([...base.keys()], [...source.keys()]))
    throw new Error('Workspace manifest inventory changed; use a reviewed toolchain migration');
  const currentWorkspace = parseWorkspace(source.get('pnpm-workspace.yaml').toString());
  const baselineWorkspace = parseWorkspace(base.get('pnpm-workspace.yaml').toString());
  if (baselineWorkspace.stable !== currentWorkspace.stable)
    throw new Error('Workspace resolver/supply-chain policy changed');
  for (const required of [
    'engineStrict: true',
    'preferFrozenLockfile: true',
    'strictPeerDependencies: true',
    'minimumReleaseAge: 1440',
  ]) {
    if (!currentWorkspace.stable.split('\n').includes(required))
      throw new Error(`Missing strict workspace policy: ${required}`);
  }
  const sourcePackages = new Map(
    [...source]
      .filter(([file]) => file.endsWith('package.json'))
      .map(([file, data]) => [file, JSON.parse(data.toString())]),
  );
  const workspaceNames = new Set([...sourcePackages.values()].map((manifest) => manifest.name));
  for (const [file, manifest] of sourcePackages) {
    const original = JSON.parse(base.get(file).toString());
    if (!same(rest(original), rest(manifest)))
      throw new Error(`Non-dependency package manifest change: ${file}`);
    for (const key of dependencyKeys) {
      const deps = manifest[key] ?? {};
      if (!deps || typeof deps !== 'object' || Array.isArray(deps))
        throw new Error(`Invalid dependency map: ${file}:${key}`);
      for (const [name, spec] of Object.entries(deps)) {
        const allowed =
          typeof spec === 'string' &&
          (exactVersion.test(spec) ||
            (spec === 'workspace:*' && workspaceNames.has(name)) ||
            (spec === 'catalog:' && Object.hasOwn(currentWorkspace.catalog, name)));
        if (!packageName.test(name) || !allowed)
          throw new Error(`Unsafe or unpinned dependency: ${file}:${name}`);
      }
    }
  }
}
export function parseLockRefreshMarker(body) {
  const text = String(body ?? '');
  const matches = [
    ...text.matchAll(/^<!-- worldforge-lock-refresh: ([a-f0-9]{40}) ([a-f0-9]{64}) -->$/gmu),
  ];
  const prefixes = [...text.matchAll(/<!--\s*worldforge-lock-refresh:/gu)];
  if (matches.length !== 1 || prefixes.length !== 1)
    throw new Error('Exactly one complete owner lock-refresh marker is required');
  return { sourceSha: matches[0][1], expectedManifest: matches[0][2] };
}
export function validateOwnerPullEvent(event, repository) {
  const pull = event?.pull_request;
  const owner = event?.repository?.owner;
  if (
    !['opened', 'synchronize', 'edited'].includes(event?.action) ||
    event?.repository?.full_name !== repository ||
    !Number.isSafeInteger(owner?.id) ||
    owner.id <= 0 ||
    typeof owner.login !== 'string' ||
    event?.sender?.id !== owner.id ||
    event?.sender?.login !== owner.login ||
    pull?.user?.id !== owner.id ||
    pull?.user?.login !== owner.login ||
    pull?.state !== 'open' ||
    pull?.draft !== true ||
    pull?.head?.ref !== 'work' ||
    pull?.base?.ref !== 'main' ||
    pull?.head?.repo?.full_name !== repository ||
    pull?.base?.repo?.full_name !== repository ||
    !Number.isSafeInteger(event?.number) ||
    event.number <= 0 ||
    pull?.number !== event.number
  )
    throw new Error(
      'Lock refresh requires an owner-authored, owner-triggered same-repository Draft work PR',
    );
  const marker = parseLockRefreshMarker(pull.body);
  assertSha(pull.base.sha, 'PR event base');
  assertSha(pull.head.sha, 'PR event head');
  if (marker.sourceSha !== pull.head.sha)
    throw new Error('Lock-refresh marker belongs to a different source revision');
  return {
    ...marker,
    baseSha: pull.base.sha,
    prNumber: event.number,
    ownerId: owner.id,
    ownerLogin: owner.login,
  };
}
export function validateMergeProof({
  eventSha,
  baseSha,
  sourceSha,
  parents,
  mergeTree,
  sourceTree,
}) {
  assertSha(eventSha, 'synthetic merge');
  if (
    eventSha === baseSha ||
    eventSha === sourceSha ||
    !same(parents, [baseSha, sourceSha]) ||
    !shaPattern.test(mergeTree ?? '') ||
    mergeTree !== sourceTree
  )
    throw new Error('PR synthetic merge is not the exact base/head tree');
}
function mergeProof(eventSha, baseSha, sourceSha, cwd) {
  assertSha(eventSha, 'synthetic merge');
  git(['merge-base', '--is-ancestor', baseSha, sourceSha], cwd);
  const parents = git(['show', '--no-patch', '--format=%P', eventSha], cwd).trim().split(/\s+/u);
  const mergeTree = git(['rev-parse', eventSha + '^{tree}'], cwd).trim();
  const sourceTree = git(['rev-parse', sourceSha + '^{tree}'], cwd).trim();
  const proof = { eventSha, baseSha, sourceSha, parents, mergeTree, sourceTree };
  validateMergeProof(proof);
  return proof;
}
export function validateIdentity({
  baseSha,
  sourceSha,
  expectedManifest,
  mainSha,
  workSha,
  checkoutSha,
  dispatchRef,
  workflowSha,
  eventSha,
  repository,
  pr,
  prNumber,
  eventMode = 'workflow_dispatch',
  pullEvent,
  owner,
  actorId,
  proof,
}) {
  for (const [label, value] of Object.entries({
    baseSha,
    sourceSha,
    mainSha,
    workSha,
    checkoutSha,
    workflowSha,
    eventSha,
  }))
    assertSha(value, label);
  if (eventMode === 'pull_request') {
    const approved = validateOwnerPullEvent(pullEvent, repository);
    if (
      approved.sourceSha !== sourceSha ||
      approved.baseSha !== baseSha ||
      approved.prNumber !== prNumber ||
      approved.expectedManifest !== expectedManifest ||
      owner?.id !== approved.ownerId ||
      owner?.login !== approved.ownerLogin ||
      String(actorId) !== String(owner.id) ||
      pr?.draft !== true ||
      pr?.user?.id !== owner.id ||
      pr?.user?.login !== owner.login ||
      parseLockRefreshMarker(pr.body).sourceSha !== sourceSha ||
      parseLockRefreshMarker(pr.body).expectedManifest !== expectedManifest ||
      dispatchRef !== `refs/pull/${prNumber}/merge` ||
      checkoutSha !== sourceSha ||
      workflowSha !== eventSha ||
      proof?.eventSha !== eventSha ||
      proof?.baseSha !== baseSha ||
      proof?.sourceSha !== sourceSha ||
      baseSha !== mainSha ||
      sourceSha !== workSha
    )
      throw new Error(
        'Owner authorization, marker, current Draft PR or candidate checkout has changed',
      );
    validateMergeProof(proof);
  } else {
    if (
      eventMode !== 'workflow_dispatch' ||
      dispatchRef !== 'refs/heads/main' ||
      baseSha !== mainSha ||
      sourceSha !== workSha ||
      checkoutSha !== baseSha ||
      workflowSha !== baseSha ||
      eventSha !== baseSha
    )
      throw new Error(
        'Manual lock refresh requires exact current trusted main checkout/workflow and current work PR',
      );
  }
  if (
    !Number.isSafeInteger(prNumber) ||
    prNumber <= 0 ||
    pr?.number !== prNumber ||
    pr?.state !== 'open' ||
    pr?.head?.ref !== 'work' ||
    pr?.base?.ref !== 'main' ||
    pr?.head?.repo?.full_name !== repository ||
    pr?.base?.repo?.full_name !== repository ||
    pr?.head?.sha !== sourceSha ||
    pr?.base?.sha !== baseSha
  ) {
    throw new Error('Source PR must be the exact current same-repository open work to main PR');
  }
  if (!digestPattern.test(expectedManifest ?? ''))
    throw new Error('Manifest SHA256 must be explicit');
}
async function copyManifestSet(manifests, output, lock) {
  await mkdir(output, { recursive: true });
  for (const [file, data] of manifests.contents) {
    const target = path.join(output, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, data, { flag: 'wx' });
  }
  await writeFile(path.join(output, lockPath), lock, { flag: 'wx' });
}
function checkClean(cwd) {
  if (git(['status', '--porcelain', '--untracked-files=all'], cwd).trim())
    throw new Error('Trusted source checkout is not clean');
}
async function remoteRefs(repository, token, prNumber) {
  if (
    !/^[^/\s]+\/[^/\s]+$/u.test(repository ?? '') ||
    !token ||
    !Number.isSafeInteger(prNumber) ||
    prNumber <= 0
  )
    throw new Error('Missing repository/PR read context');
  const get = async (route) => {
    const res = await globalThis.fetch(
      `https://api.github.com/repos/${repository}${route ? '/' + route : ''}`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
        },
      },
    );
    if (!res.ok) throw new Error(`Unable to verify ${route}: ${res.status}`);
    return res.json();
  };
  const ref = async (branch) => {
    const result = await get(`git/ref/heads/${branch}`);
    if (result.ref !== `refs/heads/${branch}` || result.object?.type !== 'commit')
      throw new Error(`Unexpected ${branch} ref response`);
    return result.object.sha;
  };
  const [mainSha, workSha, pr, repo] = await Promise.all([
    ref('main'),
    ref('work'),
    get(`pulls/${prNumber}`),
    get(''),
  ]);
  if (repo.full_name !== repository) throw new Error('GitHub repository identity mismatch');
  return { mainSha, workSha, pr, owner: repo.owner };
}
export function lockCommands(store, cache) {
  const common = ['--ignore-scripts', '--store-dir', store, '--cache-dir', cache];
  return {
    resolve: ['install', '--lockfile-only', '--no-frozen-lockfile', ...common],
    populate: ['install', '--frozen-lockfile', ...common],
    verify: ['install', '--offline', '--frozen-lockfile', ...common],
    audit: ['audit', '--audit-level=high', '--json'],
    auditFull: ['audit', '--audit-level=low', '--json'],
  };
}
export function assertAuditResult(code, report) {
  const counts = report?.metadata?.vulnerabilities;
  if (
    code !== 0 ||
    !Number.isSafeInteger(counts?.high) ||
    !Number.isSafeInteger(counts?.critical) ||
    counts.high !== 0 ||
    counts.critical !== 0
  )
    throw new Error('Audit did not prove zero high/critical advisories');
}
function runPnpm(args, cwd, env, capture = false) {
  const result = spawnSync('pnpm', args, {
    cwd,
    env,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
  });
  if (result.error) throw result.error;
  if (!capture && result.status !== 0) throw new Error(`pnpm ${args[0]} failed: ${result.status}`);
  return result;
}
const trustedPrettierConfig =
  "export default {\n  printWidth: 100,\n  singleQuote: true,\n  trailingComma: 'all',\n};\n";
const trustedEditorConfig =
  'root = true\n\n[*]\ncharset = utf-8\nend_of_line = lf\ninsert_final_newline = true\nindent_style = space\nindent_size = 2\ntrim_trailing_whitespace = true\n\n[*.md]\ntrim_trailing_whitespace = false\n\n[*.{bat,cmd}]\nend_of_line = crlf\n';
const lockFormatOptions = Object.freeze({
  parser: 'yaml',
  printWidth: 100,
  singleQuote: true,
  trailingComma: 'all',
  tabWidth: 2,
  useTabs: false,
  endOfLine: 'lf',
});
export function assertLockFormattingPolicy(
  baseConfig,
  candidateConfig,
  baseEditor,
  candidateEditor,
) {
  if (
    baseConfig !== trustedPrettierConfig ||
    candidateConfig !== baseConfig ||
    baseEditor !== trustedEditorConfig ||
    candidateEditor !== baseEditor
  )
    throw new Error(
      'Lock formatter policy differs from the audited static baseline; a separate review is required',
    );
}
export async function normalizeLockYaml(raw, prettier, yaml) {
  const before = raw.toString();
  const parse = (text) => yaml.parse(text, { strict: true, uniqueKeys: true });
  const original = parse(before);
  const formatted = await prettier.format(before, lockFormatOptions);
  if (!isDeepStrictEqual(original, parse(formatted)))
    throw new Error('Lock formatting changed parsed YAML semantics');
  if ((await prettier.format(formatted, lockFormatOptions)) !== formatted)
    throw new Error('Lock formatting was not idempotent');
  return Buffer.from(formatted, 'utf8');
}
async function loadInstalledFormattingTools(staging, base, source) {
  const baseline = JSON.parse(base.contents.get('package.json').toString());
  const candidate = JSON.parse(source.contents.get('package.json').toString());
  const localRequire = createRequire(path.join(staging, 'package.json'));
  const installed = {};
  const versions = {};
  for (const name of ['prettier', 'yaml']) {
    const expected = baseline.devDependencies?.[name];
    if (!exactVersion.test(expected ?? '') || candidate.devDependencies?.[name] !== expected)
      throw new Error(`Lock formatting tool declaration changed: ${name}`);
    const metadata = await realpath(localRequire.resolve(`${name}/package.json`));
    const entry = await realpath(localRequire.resolve(name));
    const moduleRoot = path.join(await realpath(staging), 'node_modules') + path.sep;
    if (
      !metadata.startsWith(moduleRoot) ||
      !entry.startsWith(moduleRoot) ||
      JSON.parse(await readFile(metadata, 'utf8')).version !== expected
    )
      throw new Error(`Lock formatting tool is not exact verified staging dependency: ${name}`);
    installed[name] = localRequire(name);
    versions[name] = expected;
  }
  return { ...installed, versions };
}
async function assertInputsUnchanged(directory, manifests, lockDigest) {
  for (const entry of manifests.entries) {
    if (hash(await readFile(path.join(directory, entry.path))) !== entry.sha256)
      throw new Error(`Resolver changed input manifest: ${entry.path}`);
  }
  if (hash(await readFile(path.join(directory, lockPath))) !== lockDigest)
    throw new Error('Frozen install changed candidate lockfile');
}
async function requestContext() {
  const eventMode = process.env.GITHUB_EVENT_NAME;
  const dispatchRef = process.env.GITHUB_REF;
  const repository = process.env.GITHUB_REPOSITORY;
  if (
    process.env.GITHUB_ACTIONS !== 'true' ||
    !['workflow_dispatch', 'pull_request'].includes(eventMode) ||
    process.env.GITHUB_WORKFLOW_REF !==
      `${repository}/.github/workflows/toolchain-maintenance.yml@${dispatchRef}`
  ) {
    throw new Error('Lock refresh is restricted to permanent maintenance workflow');
  }
  if (eventMode === 'pull_request') {
    const pullEvent = JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, 'utf8'));
    const approved = validateOwnerPullEvent(pullEvent, repository);
    if (
      dispatchRef !== `refs/pull/${approved.prNumber}/merge` ||
      String(process.env.GITHUB_ACTOR_ID) !== String(approved.ownerId) ||
      process.env.GITHUB_ACTOR !== approved.ownerLogin ||
      process.env.GITHUB_WORKFLOW_SHA !== process.env.GITHUB_SHA ||
      (process.env.LOCK_BASE_SHA && process.env.LOCK_BASE_SHA !== approved.baseSha) ||
      (process.env.LOCK_SOURCE_SHA && process.env.LOCK_SOURCE_SHA !== approved.sourceSha) ||
      (process.env.LOCK_PR_NUMBER && Number(process.env.LOCK_PR_NUMBER) !== approved.prNumber)
    )
      throw new Error('PR event/context mismatch');
    return { ...approved, eventMode, dispatchRef, repository, pullEvent };
  }
  if (
    dispatchRef !== 'refs/heads/main' ||
    process.env.GITHUB_SHA !== process.env.LOCK_BASE_SHA ||
    process.env.GITHUB_WORKFLOW_SHA !== process.env.LOCK_BASE_SHA
  )
    throw new Error('Manual lock refresh requires trusted main');
  return {
    eventMode,
    dispatchRef,
    repository,
    baseSha: process.env.LOCK_BASE_SHA,
    sourceSha: process.env.LOCK_SOURCE_SHA,
    expectedManifest: process.env.LOCK_MANIFEST_SHA256,
    prNumber: Number(process.env.LOCK_PR_NUMBER),
  };
}
async function refresh() {
  const request = await requestContext();
  const {
    eventMode,
    dispatchRef,
    repository,
    baseSha,
    sourceSha,
    expectedManifest,
    prNumber,
    pullEvent,
  } = request;
  const cwd = process.cwd();
  const checkoutSha = git(['rev-parse', 'HEAD'], cwd).trim();
  const proof =
    eventMode === 'pull_request'
      ? mergeProof(process.env.GITHUB_SHA, baseSha, sourceSha, cwd)
      : undefined;
  const verifyRefs = async () =>
    validateIdentity({
      baseSha,
      sourceSha,
      expectedManifest,
      checkoutSha,
      dispatchRef,
      repository,
      prNumber,
      eventMode,
      pullEvent,
      actorId: process.env.GITHUB_ACTOR_ID,
      proof,
      workflowSha: process.env.GITHUB_WORKFLOW_SHA,
      eventSha: process.env.GITHUB_SHA,
      ...(await remoteRefs(repository, process.env.GITHUB_TOKEN, prNumber)),
    });
  await verifyRefs();
  checkClean(cwd);
  git(['merge-base', '--is-ancestor', baseSha, sourceSha], cwd);
  const authorityBytes = fileAt(baseSha, authorityPath, cwd);
  const sourceAuthorityBytes = fileAt(sourceSha, authorityPath, cwd);
  const authority = JSON.parse(authorityBytes.toString());
  const candidateAuthority = JSON.parse(sourceAuthorityBytes.toString());
  // Only the newly introduced maintenance entry/routing metadata may differ.
  const {
    controlledLockRefresh: newRefresh,
    maintenancePushPaths: newPaths,
    ...newAuthority
  } = candidateAuthority;
  const {
    controlledLockRefresh: oldRefresh,
    maintenancePushPaths: oldPaths,
    ...oldAuthority
  } = authority;
  const expectedRefresh = {
    workflow: '.github/workflows/toolchain-maintenance.yml',
    mode: 'lock-refresh',
    script: 'scripts/controlled-lock-refresh.mjs',
    runner: 'ubuntu-24.04',
    sourceBranch: 'work',
    baseBranch: 'main',
    artifactPrefix: 'worldforge-candidate-lock-',
    requiresAuditLevel: 'high',
  };
  if (!same(newRefresh, expectedRefresh) || (oldRefresh && !same(oldRefresh, newRefresh)))
    throw new Error('Controlled lock refresh authority is missing or changed');
  if (
    !same(newAuthority, oldAuthority) ||
    !same(
      newPaths.filter((file) => file !== 'scripts/controlled-lock-refresh.mjs'),
      oldPaths.filter((file) => file !== 'scripts/controlled-lock-refresh.mjs'),
    )
  )
    throw new Error('Toolchain runtime/policy changes require a separate reviewed migration');
  const base = readManifestSet(baseSha, cwd),
    source = readManifestSet(sourceSha, cwd);
  if (source.sha256 !== expectedManifest)
    throw new Error('Candidate manifest fingerprint mismatch');
  validateManifestChanges(base.contents, source.contents);
  const formatterConfig = fileAt(baseSha, 'prettier.config.mjs', cwd);
  const editorConfig = fileAt(baseSha, '.editorconfig', cwd);
  assertLockFormattingPolicy(
    formatterConfig.toString(),
    fileAt(sourceSha, 'prettier.config.mjs', cwd).toString(),
    editorConfig.toString(),
    fileAt(sourceSha, '.editorconfig', cwd).toString(),
  );
  const originalLock = fileAt(baseSha, lockPath, cwd);
  if (!originalLock.equals(fileAt(sourceSha, lockPath, cwd)))
    throw new Error(
      'Source lock must match current trusted main; generated lock may not re-enter the resolver',
    );
  if (process.versions.node !== authority.nodeRuntimeVersion)
    throw new Error('Node runtime differs from toolchain authority');
  const runner = process.env.RUNNER_TEMP;
  if (
    !runner ||
    !path.isAbsolute(runner) ||
    path.resolve(runner).startsWith(path.resolve(cwd) + path.sep)
  )
    throw new Error('Runner temp must be isolated from source checkout');
  const scratch = await mkdtemp(path.join(runner, 'worldforge-lock-refresh-'));
  const diagnostics = path.join(runner, 'worldforge-lock-refresh-diagnostics');
  const output = path.join(runner, 'worldforge-lock-refresh-result');
  await mkdir(diagnostics, { recursive: false });
  const staging = path.join(scratch, 'resolve'),
    restore = path.join(scratch, 'restore');
  const store = path.join(scratch, 'store'),
    cache = path.join(scratch, 'cache'),
    home = path.join(scratch, 'home');
  await mkdir(home);
  // Environment intentionally contains no GitHub credential or candidate pnpm config.
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    CI: 'true',
    COREPACK_ENABLE_AUTO_PIN: '0',
    XDG_CONFIG_HOME: path.join(home, 'config'),
    XDG_CACHE_HOME: path.join(home, 'cache'),
    npm_config_registry: 'https://registry.npmjs.org/',
    npm_config_userconfig: path.join(home, '.npmrc'),
  };
  if (runPnpm(['--version'], scratch, env, true).stdout.trim() !== authority.bundledPnpmVersion)
    throw new Error('pnpm version differs from toolchain authority');
  try {
    await copyManifestSet(source, staging, originalLock);
    const commands = lockCommands(store, cache);
    runPnpm(commands.resolve, staging, env);
    const rawLock = await readFile(path.join(staging, lockPath));
    const rawDigest = hash(rawLock);
    await assertInputsUnchanged(staging, source, rawDigest);
    runPnpm(commands.populate, staging, env);
    await assertInputsUnchanged(staging, source, rawDigest);
    // Use the exact already-installed baseline tools, never a candidate JS config.
    const formatTools = await loadInstalledFormattingTools(staging, base, source);
    const candidateLock = await normalizeLockYaml(rawLock, formatTools.prettier, formatTools.yaml);
    const candidateDigest = hash(candidateLock);
    await writeFile(path.join(staging, lockPath), candidateLock);
    await assertInputsUnchanged(staging, source, candidateDigest);
    // Independent empty workspace verifies the *normalized* lock, no registry fetch.
    await copyManifestSet(source, restore, candidateLock);
    runPnpm(commands.verify, restore, env);
    await assertInputsUnchanged(restore, source, candidateDigest);
    // Full advisory diagnostics are informational. Keep actual stdout/stderr/exit
    // status even when moderate/low findings make the command exit nonzero.
    const fullAudit = runPnpm(commands.auditFull, restore, env, true);
    await writeFile(path.join(diagnostics, 'audit-full.json'), fullAudit.stdout ?? '');
    await writeFile(path.join(diagnostics, 'audit-full.stderr.txt'), fullAudit.stderr ?? '');
    let fullAuditSummary = null;
    let fullAuditJsonParsed = false;
    try {
      const fullReport = JSON.parse(fullAudit.stdout);
      fullAuditSummary = fullReport?.metadata?.vulnerabilities ?? null;
      fullAuditJsonParsed = true;
    } catch {
      console.warn(
        'Full audit diagnostic did not return JSON; high gate still runs independently.',
      );
    }
    const audit = runPnpm(commands.audit, restore, env, true);
    await writeFile(path.join(diagnostics, 'audit.json'), audit.stdout ?? '');
    await writeFile(path.join(diagnostics, 'audit.stderr.txt'), audit.stderr ?? '');
    const report = JSON.parse(audit.stdout);
    assertAuditResult(audit.status, report);
    await assertInputsUnchanged(restore, source, candidateDigest);
    await verifyRefs();
    checkClean(cwd);
    const manifest = {
      schemaVersion: 1,
      repository: process.env.GITHUB_REPOSITORY,
      baseSha,
      sourceSha,
      prNumber,
      dispatchRef,
      eventMode,
      eventSha: process.env.GITHUB_SHA,
      workflowSha: process.env.GITHUB_WORKFLOW_SHA,
      sourceCommitSha256: hash(git(['cat-file', 'commit', sourceSha], cwd, 'buffer')),
      sourceTreeSha: git(['rev-parse', sourceSha + '^{tree}'], cwd).trim(),
      baseCommitSha256: hash(git(['cat-file', 'commit', baseSha], cwd, 'buffer')),
      workflowRunId: process.env.GITHUB_RUN_ID,
      sourceAuthoritySha256: hash(sourceAuthorityBytes),
      toolchainAuthoritySha256: hash(authorityBytes),
      manifestSha256: source.sha256,
      manifestFiles: source.entries,
      baseLockSha256: hash(originalLock),
      candidateLockSha256: candidateDigest,
      rawResolvedLockSha256: rawDigest,
      lockFormatting: {
        prettier: formatTools.versions.prettier,
        yaml: formatTools.versions.yaml,
        prettierConfigSha256: hash(formatterConfig),
        editorConfigSha256: hash(editorConfig),
        parsedYamlEquivalent: true,
        idempotent: true,
      },
      fullAuditDiagnostic: {
        exitCode: fullAudit.status,
        jsonParsed: fullAuditJsonParsed,
        vulnerableCounts: fullAuditSummary,
        jsonSha256: hash(fullAudit.stdout ?? ''),
        stderrSha256: hash(fullAudit.stderr ?? ''),
      },
      auditSha256: hash(audit.stdout),
      node: process.versions.node,
      pnpm: authority.bundledPnpmVersion,
      offlineFrozenRecheck: true,
      audit: report.metadata.vulnerabilities,
    };
    await mkdir(output, { recursive: false });
    await writeFile(path.join(output, lockPath), candidateLock);
    await writeFile(path.join(output, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    await copyFile(path.join(diagnostics, 'audit.json'), path.join(output, 'audit.json'));
    for (const name of ['audit-full.json', 'audit-full.stderr.txt'])
      await copyFile(path.join(diagnostics, name), path.join(output, name));
    const files = [
      lockPath,
      'manifest.json',
      'audit.json',
      'audit-full.json',
      'audit-full.stderr.txt',
    ];
    await writeFile(
      path.join(output, 'SHA256SUMS.txt'),
      (
        await Promise.all(
          files.map(async (file) => `${hash(await readFile(path.join(output, file)))}  ${file}`),
        )
      ).join('\n') + '\n',
    );
    console.log(`Validated candidate lock ${candidateDigest}; no ref was modified.`);
  } catch (error) {
    await writeFile(
      path.join(diagnostics, 'failure.json'),
      JSON.stringify(
        { sourceSha, baseSha, prNumber, error: String(error.message ?? error) },
        null,
        2,
      ) + '\n',
    );
    throw error;
  } finally {
    checkClean(cwd);
  }
}
async function verifyBootstrap() {
  const request = await requestContext();
  const { baseSha, sourceSha, eventMode } = request;
  const cwd = process.cwd();
  assertSha(baseSha, 'base');
  if (git(['rev-parse', 'refs/remotes/origin/main'], cwd).trim() !== baseSha)
    throw new Error('Bootstrap base must be fetched current main');
  checkClean(cwd);
  if (eventMode === 'pull_request') {
    const eventSha = process.env.GITHUB_SHA;
    if (git(['rev-parse', 'HEAD'], cwd).trim() !== eventSha)
      throw new Error('Initial checkout is not the PR synthetic merge');
    mergeProof(eventSha, baseSha, sourceSha, cwd);
    git(['checkout', '--detach', sourceSha], cwd);
    if (git(['rev-parse', 'HEAD'], cwd).trim() !== sourceSha)
      throw new Error('Detached candidate checkout mismatch');
  } else if (git(['rev-parse', 'HEAD'], cwd).trim() !== baseSha) {
    throw new Error('Manual bootstrap checkout must be current trusted main');
  }
  const baseAuthority = JSON.parse(fileAt(baseSha, authorityPath, cwd).toString());
  const committedPackage = JSON.parse(fileAt(baseSha, 'package.json', cwd).toString());
  const checkedOutPackage = JSON.parse(await readFile(path.join(cwd, 'package.json'), 'utf8'));
  if (
    committedPackage.packageManager !== `pnpm@${baseAuthority.bundledPnpmVersion}` ||
    checkedOutPackage.packageManager !== committedPackage.packageManager ||
    process.versions.node !== baseAuthority.nodeRuntimeVersion
  )
    throw new Error('Bootstrap package manager or Node changed');
  checkClean(cwd);
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === 'manifest-hash') {
    const set = readManifestSet(process.argv[3]);
    console.log(JSON.stringify({ manifestSha256: set.sha256, files: set.entries }, null, 2));
  } else if (process.argv[2] === 'verify-bootstrap') await verifyBootstrap();
  else if (process.argv[2] === 'refresh') await refresh();
  else throw new Error('Use manifest-hash <full source SHA> or trusted maintenance refresh');
}
