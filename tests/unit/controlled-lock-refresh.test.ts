import { describe, expect, it } from 'vitest';
import {
  assertAuditResult,
  normalizeLockYaml,
  assertLockFormattingPolicy,
  lockCommands,
  readManifestSet,
  validateIdentity,
  validateOwnerPullEvent,
  validateMergeProof,
  parseLockRefreshMarker,
  validateManifestChanges,
} from '../../scripts/controlled-lock-refresh.mjs';

const config = `packages:
  - packages/*
engineStrict: true
preferFrozenLockfile: true
strictPeerDependencies: true
minimumReleaseAge: 1440
allowBuilds:
  electron: true
overrides:
  undici: 7.29.0
catalog:
  typescript: 6.0.3
`;
const baseline = () =>
  new Map([
    ['pnpm-workspace.yaml', Buffer.from(config)],
    [
      'package.json',
      Buffer.from(
        JSON.stringify({
          name: 'root',
          packageManager: 'pnpm@11.21.0',
          scripts: { test: 'old' },
          dependencies: { undici: '7.29.0' },
        }),
      ),
    ],
    [
      'packages/a/package.json',
      Buffer.from(JSON.stringify({ name: 'a', dependencies: { undici: '7.29.0' } })),
    ],
  ]);
describe('受控候选锁解析', () => {
  it('允许实际依赖声明和治理scripts差异，不降低workspace安全解析策略', () => {
    const candidate = baseline();
    candidate.set(
      'pnpm-workspace.yaml',
      Buffer.from(config.replace('undici: 7.29.0', 'undici: 7.30.1\n  "@xmldom/xmldom": 0.9.12')),
    );
    candidate.set(
      'package.json',
      Buffer.from(
        JSON.stringify({
          name: 'root',
          packageManager: 'pnpm@11.21.0',
          scripts: { test: 'new' },
          dependencies: { undici: '7.30.1' },
        }),
      ),
    );
    expect(() => validateManifestChanges(baseline(), candidate)).not.toThrow();
  });
  it('仅overrides可用package@整数major选择器且必须同major精确版本', async () => {
    const yaml = await import('yaml');
    const source = baseline();
    const workspace = config.replace(
      'undici: 7.29.0',
      'undici: 7.29.0\n  semver@6: 6.3.2\n  semver@7: 7.8.6\n  "@scope/library@0": 0.2.1',
    );
    source.set('pnpm-workspace.yaml', Buffer.from(workspace));
    expect(yaml.parse(workspace).overrides).toMatchObject({
      'semver@6': '6.3.2',
      'semver@7': '7.8.6',
      '@scope/library@0': '0.2.1',
    });
    expect(() => validateManifestChanges(baseline(), source)).not.toThrow();
    for (const declaration of [
      'semver@6: 7.8.6',
      'semver@06: 6.3.2',
      'semver@6: 06.3.2',
      'semver@6: 6.03.2',
      'semver@6: "^6.3.2"',
      'semver@^6: 6.3.2',
      'semver@6.3: 6.3.2',
      'semver@6.3.1: 6.3.2',
      'semver@6.0.0-7.0.0: 6.3.2',
      'foo>semver@6: 6.3.2',
      '"@scope/library@0": 1.2.0',
      '"@scope/library@*": 0.2.1',
      'semver@6: 6.3.2\n  "semver@6": 6.3.3',
    ]) {
      const invalid = baseline();
      invalid.set(
        'pnpm-workspace.yaml',
        Buffer.from(config.replace('undici: 7.29.0', 'undici: 7.29.0\n  ' + declaration)),
      );
      expect(() => validateManifestChanges(baseline(), invalid)).toThrow(
        'Unsafe workspace overrides declaration',
      );
    }
    const reviewedScope = baseline();
    reviewedScope.set(
      'pnpm-workspace.yaml',
      Buffer.from(
        config.replace('undici: 7.29.0', 'undici: 7.29.0\n  \"@electron/asar>glob\": 15.0.20'),
      ),
    );
    expect(() => validateManifestChanges(baseline(), reviewedScope)).not.toThrow();
    for (const pair of [
      '"@electron/asar>glob": 15.0.19',
      '"@electron/asar>glob": 16.0.0',
      '"@electron/packager>glob": 15.0.20',
    ]) {
      const invalid = baseline();
      invalid.set(
        'pnpm-workspace.yaml',
        Buffer.from(config.replace('undici: 7.29.0', 'undici: 7.29.0\n  ' + pair)),
      );
      expect(() => validateManifestChanges(baseline(), invalid)).toThrow(
        'Unsafe workspace overrides declaration',
      );
    }
    const invalidCatalog = baseline();
    invalidCatalog.set(
      'pnpm-workspace.yaml',
      Buffer.from(config.replace('typescript: 6.0.3', 'typescript@6: 6.0.3')),
    );
    expect(() => validateManifestChanges(baseline(), invalidCatalog)).toThrow(
      'Unsafe workspace catalog declaration',
    );
  });
  it('拒绝release-age、strict或registry配置漂移', () => {
    for (const altered of [
      config.replace('minimumReleaseAge: 1440', 'minimumReleaseAge: 0'),
      config.replace('strictPeerDependencies: true', 'strictPeerDependencies: false'),
      config + 'registry: https://example.test\n',
    ]) {
      const source = baseline();
      source.set('pnpm-workspace.yaml', Buffer.from(altered));
      expect(() => validateManifestChanges(baseline(), source)).toThrow();
    }
  });
  it('拒绝git/url、本地路径、非精确版本、引入pnpm hooks和伪造workspace身份', () => {
    for (const spec of [
      'git+https://example.test/a.git',
      'file:../b',
      '^7.29.0',
      'https://example.test/a.tgz',
      'workspace:*',
    ]) {
      const source = baseline();
      source.set(
        'packages/a/package.json',
        Buffer.from(JSON.stringify({ name: 'a', dependencies: { undici: spec } })),
      );
      expect(() => validateManifestChanges(baseline(), source)).toThrow();
    }
    const source = baseline();
    source.set(
      'package.json',
      Buffer.from(
        JSON.stringify({
          name: 'root',
          packageManager: 'pnpm@11.21.0',
          pnpm: { pnpmfile: 'evil.js' },
          dependencies: { undici: '7.29.0' },
        }),
      ),
    );
    expect(() => validateManifestChanges(baseline(), source)).toThrow();
  });
  it('手工调度只允许可信main，必须绑定真实同仓开放PR及工作流SHA', () => {
    const baseSha = 'a'.repeat(40),
      sourceSha = 'b'.repeat(40);
    const repository = 'owner/repo';
    const pr = {
      number: 443,
      state: 'open',
      head: { ref: 'work', repo: { full_name: repository }, sha: sourceSha },
      base: { ref: 'main', repo: { full_name: repository }, sha: baseSha },
    };
    const identity = {
      baseSha,
      sourceSha,
      expectedManifest: 'c'.repeat(64),
      mainSha: baseSha,
      workSha: sourceSha,
      checkoutSha: baseSha,
      dispatchRef: 'refs/heads/main',
      workflowSha: baseSha,
      eventSha: baseSha,
      repository,
      pr,
      prNumber: 443,
    };
    expect(() => validateIdentity(identity)).not.toThrow();
    for (const changed of [
      {
        dispatchRef: 'refs/heads/work',
        checkoutSha: sourceSha,
        workflowSha: sourceSha,
        eventSha: sourceSha,
      },
      { workSha: 'd'.repeat(40) },
      { workflowSha: 'e'.repeat(40) },
      { pr: { ...pr, state: 'closed' } },
      { pr: { ...pr, head: { ...pr.head, repo: { full_name: 'other/repo' } } } },
      { pr: { ...pr, base: { ...pr.base, sha: 'e'.repeat(40) } } },
    ]) {
      expect(() => validateIdentity({ ...identity, ...changed })).toThrow();
    }
  });
  it('仅接受精确、唯一、当前owner明确授权的PR标记', () => {
    const head = 'b'.repeat(40),
      base = 'a'.repeat(40),
      digest = 'c'.repeat(64);
    const repository = 'owner/repo';
    const owner = { id: 42, login: 'owner' };
    const body = `## 验收\n<!-- worldforge-lock-refresh: ${head} ${digest} -->`;
    const pull = {
      number: 10,
      state: 'open',
      draft: true,
      body,
      user: owner,
      head: { ref: 'work', sha: head, repo: { full_name: repository } },
      base: { ref: 'main', sha: base, repo: { full_name: repository } },
    };
    const event = {
      action: 'edited',
      number: 10,
      repository: { full_name: repository, owner },
      sender: owner,
      pull_request: pull,
    };
    expect(validateOwnerPullEvent(event, repository)).toEqual({
      sourceSha: head,
      expectedManifest: digest,
      baseSha: base,
      prNumber: 10,
      ownerId: 42,
      ownerLogin: 'owner',
    });
    for (const modified of [
      { ...event, sender: { id: 99, login: 'other' } },
      { ...event, pull_request: { ...pull, user: { id: 99, login: 'other' } } },
      { ...event, pull_request: { ...pull, draft: false } },
      { ...event, pull_request: { ...pull, head: { ...pull.head, sha: 'd'.repeat(40) } } },
      { ...event, pull_request: { ...pull, body: body + '\n' + body } },
      {
        ...event,
        pull_request: { ...pull, head: { ...pull.head, repo: { full_name: 'fork/repo' } } },
      },
    ])
      expect(() => validateOwnerPullEvent(modified, repository)).toThrow();
    expect(() => parseLockRefreshMarker(body.replace('refresh: ', 'refresh:  '))).toThrow();
    const merge = 'd'.repeat(40),
      tree = 'e'.repeat(40);
    const proof = {
      eventSha: merge,
      sourceSha: head,
      baseSha: base,
      parents: [base, head],
      mergeTree: tree,
      sourceTree: tree,
    };
    expect(() => validateMergeProof(proof)).not.toThrow();
    for (const unsafe of [
      { parents: [head, base] },
      { sourceTree: 'f'.repeat(40) },
      { eventSha: head },
    ]) {
      expect(() => validateMergeProof({ ...proof, ...unsafe })).toThrow();
    }
    const input = {
      eventMode: 'pull_request',
      baseSha: base,
      sourceSha: head,
      expectedManifest: digest,
      mainSha: base,
      workSha: head,
      checkoutSha: head,
      dispatchRef: 'refs/pull/10/merge',
      workflowSha: merge,
      eventSha: merge,
      repository,
      prNumber: 10,
      pr: pull,
      pullEvent: event,
      owner,
      actorId: '42',
      proof,
    };
    expect(() => validateIdentity(input)).not.toThrow();
    for (const stale of [
      { pr: { ...pull, body: 'removed' } },
      { pr: { ...pull, draft: false } },
      { checkoutSha: merge },
      { workflowSha: head },
      { actorId: '99' },
      { proof: { ...proof, parents: [base, 'f'.repeat(40)] } },
    ]) {
      expect(() => validateIdentity({ ...input, ...stale })).toThrow();
    }
  });
  it('真实synthetic merge两父/同树验证后才切到精确候选checkout', async () => {
    const { execFileSync, spawnSync } = await import('node:child_process');
    const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { fileURLToPath } = await import('node:url');
    const path = await import('node:path');
    const temporary = await mkdtemp(path.join(tmpdir(), 'worldforge-lock-bootstrap-'));
    const cwd = path.join(temporary, 'source');
    await mkdir(cwd);
    const git = (...args: string[]) =>
      execFileSync('git', args, {
        cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
    try {
      git('init');
      git('config', 'user.name', 'Test');
      git('config', 'user.email', 'test@example.com');
      await mkdir(path.join(cwd, 'docs', 'process'), { recursive: true });
      await writeFile(
        path.join(cwd, 'docs', 'process', 'CURRENT_WORKSPACE_TOOLCHAIN.json'),
        JSON.stringify({
          bundledPnpmVersion: '11.21.0',
          nodeRuntimeVersion: process.versions.node,
        }),
      );
      await writeFile(
        path.join(cwd, 'package.json'),
        JSON.stringify({ packageManager: 'pnpm@11.21.0' }),
      );
      git('add', '.');
      git('commit', '-m', 'base');
      const base = git('rev-parse', 'HEAD');
      await writeFile(path.join(cwd, 'product.ts'), 'export const product=1;');
      git('add', '.');
      git('commit', '-m', 'source');
      const head = git('rev-parse', 'HEAD'),
        tree = git('rev-parse', head + '^{tree}');
      const merge = git('commit-tree', tree, '-p', base, '-p', head, '-m', 'merge');
      const wrong = git('commit-tree', tree, '-p', head, '-p', base, '-m', 'wrong');
      git('update-ref', 'refs/remotes/origin/main', base);
      const repository = 'owner/repo',
        owner = { id: 42, login: 'owner' };
      const event = {
        action: 'edited',
        number: 10,
        repository: { full_name: repository, owner },
        sender: owner,
        pull_request: {
          number: 10,
          state: 'open',
          draft: true,
          user: owner,
          body: `<!-- worldforge-lock-refresh: ${head} ${'c'.repeat(64)} -->`,
          base: { ref: 'main', sha: base, repo: { full_name: repository } },
          head: { ref: 'work', sha: head, repo: { full_name: repository } },
        },
      };
      const eventPath = path.join(temporary, 'event.json');
      await writeFile(eventPath, JSON.stringify(event));
      const script = fileURLToPath(
        new URL('../../scripts/controlled-lock-refresh.mjs', import.meta.url),
      );
      const run = (sha: string) => {
        git('checkout', '--detach', sha);
        return spawnSync(process.execPath, [script, 'verify-bootstrap'], {
          cwd,
          encoding: 'utf8',
          env: {
            ...process.env,
            GITHUB_ACTIONS: 'true',
            GITHUB_EVENT_NAME: 'pull_request',
            GITHUB_REF: 'refs/pull/10/merge',
            GITHUB_REPOSITORY: repository,
            GITHUB_WORKFLOW_REF:
              repository + '/.github/workflows/toolchain-maintenance.yml@refs/pull/10/merge',
            GITHUB_SHA: sha,
            GITHUB_WORKFLOW_SHA: sha,
            GITHUB_ACTOR_ID: '42',
            GITHUB_ACTOR: 'owner',
            GITHUB_EVENT_PATH: eventPath,
            LOCK_BASE_SHA: base,
          },
        });
      };
      const valid = run(merge);
      expect(valid.stderr).toBe('');
      expect(valid.status).toBe(0);
      expect(git('rev-parse', 'HEAD')).toBe(head);
      expect(run(wrong).status).not.toBe(0);
      expect(git('rev-parse', 'HEAD')).toBe(wrong);
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  });
  it('真实Git树只读取受信workspace manifest，忽略无关产品文件并拒绝符号链接', async () => {
    const { execFileSync } = await import('node:child_process');
    const { mkdtemp, mkdir, writeFile, symlink, rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const path = await import('node:path');
    const cwd = await mkdtemp(path.join(tmpdir(), 'worldforge-lock-manifests-'));
    const git = (...args: string[]) =>
      execFileSync('git', args, {
        cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
    try {
      git('init');
      git('config', 'user.name', 'Test');
      git('config', 'user.email', 'test@example.com');
      for (const [relative, data] of baseline()) {
        const absolute = path.join(cwd, relative);
        await mkdir(path.dirname(absolute), { recursive: true });
        await writeFile(absolute, data);
      }
      await mkdir(path.join(cwd, 'docs', 'sample'), { recursive: true });
      await writeFile(path.join(cwd, 'docs', 'sample', 'package.json'), 'not a workspace manifest');
      git('add', '.');
      git('commit', '-m', 'baseline');
      const first = readManifestSet(git('rev-parse', 'HEAD'), cwd);
      expect(first.entries).toHaveLength(3);
      await writeFile(
        path.join(cwd, 'docs', 'sample', 'package.json'),
        'changed unrelated product fixture',
      );
      git('add', '.');
      git('commit', '-m', 'product update');
      expect(readManifestSet(git('rev-parse', 'HEAD'), cwd).sha256).toBe(first.sha256);
      await rm(path.join(cwd, 'packages', 'a', 'package.json'));
      await symlink('../../package.json', path.join(cwd, 'packages', 'a', 'package.json'));
      git('add', '.');
      git('commit', '-m', 'symlink');
      expect(() => readManifestSet(git('rev-parse', 'HEAD'), cwd)).toThrow(
        'non-regular committed input',
      );
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });
  it('仅解析阶段允许写锁，预热和隔离复验冻结锁并禁止生命周期', () => {
    const plan = lockCommands('/tmp/store', '/tmp/cache');
    expect(plan.resolve).toEqual(
      expect.arrayContaining(['--lockfile-only', '--no-frozen-lockfile', '--ignore-scripts']),
    );
    expect(plan.populate).toEqual(
      expect.arrayContaining(['--frozen-lockfile', '--ignore-scripts']),
    );
    expect(plan.verify).toEqual(
      expect.arrayContaining(['--offline', '--frozen-lockfile', '--ignore-scripts']),
    );
    expect(plan.audit).toEqual(['audit', '--audit-level=high', '--json']);
    expect(plan.auditFull).toEqual(['audit', '--audit-level=low', '--json']);
  });
  it('实际Prettier规范化锁fixture，严格YAML等价且禁止变更依赖版本', async () => {
    const prettier = await import('prettier');
    const yaml = await import('yaml');
    const raw = Buffer.from(
      "lockfileVersion: '9.0'\nsettings:\n    autoInstallPeers: true\n    excludeLinksFromLockfile: false\nimporters:\n    .:\n        dependencies:\n            undici:\n                specifier: 7.30.1\n                version: 7.30.1\n",
    );
    const formatted = await normalizeLockYaml(raw, prettier, yaml);
    expect(formatted.equals(raw)).toBe(false);
    expect(yaml.parse(formatted.toString())).toEqual(yaml.parse(raw.toString()));
    expect((await normalizeLockYaml(formatted, prettier, yaml)).equals(formatted)).toBe(true);
    const dishonest = { format: async () => formatted.toString().replaceAll('7.30.1', '7.30.2') };
    await expect(normalizeLockYaml(raw, dishonest, yaml)).rejects.toThrow(
      'changed parsed YAML semantics',
    );
    await expect(normalizeLockYaml(Buffer.from('a: 1\na: 2\n'), prettier, yaml)).rejects.toThrow();
  });
  it('格式设置只接受可信静态基线，不执行候选JS配置', async () => {
    const { readFile } = await import('node:fs/promises');
    const config = await readFile('prettier.config.mjs', 'utf8');
    const editor = await readFile('.editorconfig', 'utf8');
    expect(() => assertLockFormattingPolicy(config, config, editor, editor)).not.toThrow();
    expect(() =>
      assertLockFormattingPolicy(config, config + 'console.log("candidate");', editor, editor),
    ).toThrow();
    expect(() =>
      assertLockFormattingPolicy(
        config,
        config,
        editor,
        editor.replace('indent_size = 2', 'indent_size = 4'),
      ),
    ).toThrow();
  });
  it('audit必须真实退出成功且明确high、critical为0，拒绝缺字段或伪成功', () => {
    expect(() =>
      assertAuditResult(0, { metadata: { vulnerabilities: { high: 0, critical: 0 } } }),
    ).not.toThrow();
    for (const [code, report] of [
      [1, { metadata: { vulnerabilities: { high: 0, critical: 0 } } }],
      [0, {}],
      [0, { metadata: { vulnerabilities: { high: 1, critical: 0 } } }],
      [0, { metadata: { vulnerabilities: { high: 0, critical: 1 } } }],
    ]) {
      expect(() => assertAuditResult(code, report)).toThrow();
    }
  });
});
