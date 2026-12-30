import { describe, expect, it } from 'vitest';
import {
  assertAuditResult,
  lockCommands,
  readManifestSet,
  validateIdentity,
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
  it('main或work手工调度均需要当前真实同仓开放PR及完全一致的工作流SHA', () => {
    const baseSha = 'a'.repeat(40),
      sourceSha = 'b'.repeat(40);
    const repository = 'owner/repo';
    const pr = {
      number: 443,
      state: 'open',
      head: { ref: 'work', repo: { full_name: repository }, sha: sourceSha },
      base: { ref: 'main', repo: { full_name: repository }, sha: baseSha },
    };
    for (const [dispatchRef, sha] of [
      ['refs/heads/main', baseSha],
      ['refs/heads/work', sourceSha],
    ]) {
      const identity = {
        baseSha,
        sourceSha,
        expectedManifest: 'c'.repeat(64),
        mainSha: baseSha,
        workSha: sourceSha,
        checkoutSha: sha,
        dispatchRef,
        workflowSha: sha,
        eventSha: sha,
        repository,
        pr,
        prNumber: 443,
      };
      expect(() => validateIdentity(identity)).not.toThrow();
      for (const changed of [
        { workSha: 'd'.repeat(40) },
        { workflowSha: 'e'.repeat(40) },
        { pr: { ...pr, state: 'closed' } },
        { pr: { ...pr, head: { ...pr.head, repo: { full_name: 'other/repo' } } } },
        { pr: { ...pr, base: { ...pr.base, sha: 'e'.repeat(40) } } },
      ]) {
        expect(() => validateIdentity({ ...identity, ...changed })).toThrow();
      }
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
