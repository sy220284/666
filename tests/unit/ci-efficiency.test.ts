import { describe, expect, it } from 'vitest';

import { baseGateAction } from '../../.github/governance/automerge-base-gate.mjs';
import { waitForSynchronizedIntegrationRef } from '../../.github/governance/work-synchronization.mjs';
import {
  assertPullEvidence,
  verifyCurrentPrEvidence,
} from '../../scripts/evidence-policy-entry.mjs';
import { riskPlan, securityPerformanceRoute } from '../../scripts/ci-risk-policy.mjs';
import { fullQualityRunPassed, taskIdFromPullBody } from '../../scripts/ready-closure-route.mjs';

describe('自动化恢复效率', () => {
  it('坏main进入healing路径而不是阻塞后续修复PR', () => {
    expect(baseGateAction('ready')).toBe('proceed');
    expect(baseGateAction('failed')).toBe('heal');
    expect(baseGateAction('pending')).toBe('wait');
  });

  it('集成分支ref更新后允许GitHub短暂返回旧值', async () => {
    const mainSha = 'a'.repeat(40);
    const oldSha = 'b'.repeat(40);
    let reads = 0;
    await expect(
      waitForSynchronizedIntegrationRef(
        async () => {
          reads += 1;
          return { object: { sha: reads < 3 ? oldSha : mainSha } };
        },
        mainSha,
        { attempts: 3, intervalMs: 0 },
      ),
    ).resolves.toBe(mainSha);
    expect(reads).toBe(3);
  });
});

describe('当前PR独立验收', () => {
  const body =
    '## 需求\n修复当前正文编辑撤销时数据不一致。\n## 验收标准\n撤销后正文恢复到原始内容且版本不变。\n## 验证证据\n执行 pnpm test:unit，测试通过。';
  it('无任务卡的产品和治理PR使用同一证据规则', () => {
    expect(assertPullEvidence(body).requirements).toContain('正文');
    expect(assertPullEvidence('<!-- worldforge-task: M13-01 -->\n' + body)).toEqual(
      assertPullEvidence(body),
    );
  });
  it('拒绝空正文、仅旧marker、占位字段或空泛验证证据', () => {
    for (const invalid of [
      '',
      '<!-- worldforge-task: M13-01 -->',
      body.replace('执行 pnpm test:unit，测试通过。', '全部通过'),
      body.replace('执行 pnpm test:unit，测试通过。', '经过充分验证所有项目成功'),
    ]) {
      expect(() => assertPullEvidence(invalid)).toThrow();
    }
  });
  it('真实Git差异允许无任务卡产品PR，并拒绝治理越界及删除重命名', async () => {
    const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const path = await import('node:path');
    const { execFileSync } = await import('node:child_process');
    const repositoryRoot = await mkdtemp(path.join(tmpdir(), 'worldforge-pr-evidence-'));
    const git = (...args: string[]) =>
      execFileSync('git', args, {
        cwd: repositoryRoot,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
    try {
      git('init');
      git('config', 'user.name', 'Test');
      git('config', 'user.email', 'test@example.com');
      await mkdir(path.join(repositoryRoot, 'packages'), { recursive: true });
      await mkdir(path.join(repositoryRoot, 'scripts'), { recursive: true });
      await writeFile(path.join(repositoryRoot, 'packages', 'product.ts'), 'export const x=1;');
      git('add', '.');
      git('commit', '-m', 'base');
      const baseSha = git('rev-parse', 'HEAD');
      await writeFile(path.join(repositoryRoot, 'packages', 'product.ts'), 'export const x=2;');
      git('add', '.');
      git('commit', '-m', 'change');
      const headSha = git('rev-parse', 'HEAD');
      const input = { repositoryRoot, baseSha, headSha, pullBody: body, final: true };
      await expect(verifyCurrentPrEvidence({ ...input, headRef: 'work' })).resolves.toEqual([
        'packages/product.ts',
      ]);
      await expect(verifyCurrentPrEvidence({ ...input, headRef: 'governance' })).rejects.toThrow(
        'Governance branch cannot change product path',
      );
      await expect(
        verifyCurrentPrEvidence({ ...input, headRef: 'work', pullBody: '' }),
      ).rejects.toThrow('PR 需求');
      git('mv', 'packages/product.ts', 'scripts/product.ts');
      git('commit', '-m', 'rename');
      await expect(
        verifyCurrentPrEvidence({
          ...input,
          baseSha: headSha,
          headSha: git('rev-parse', 'HEAD'),
          headRef: 'governance',
        }),
      ).rejects.toThrow('packages/product.ts');
    } finally {
      await rm(repositoryRoot, { recursive: true, force: true });
    }
  });
  it('校验必须绑定真实PR checkout和base', async () => {
    await expect(
      verifyCurrentPrEvidence({
        baseSha: 'a'.repeat(40),
        headSha: 'b'.repeat(40),
        headRef: 'work',
        pullBody: body,
        final: true,
      }),
    ).rejects.toThrow('checkout SHA mismatch');
  });
});

describe('Security与Performance风险路由', () => {
  it('普通治理维护只保留Secret Scan，不跑应用安全/依赖审计/性能预算', () => {
    expect(
      securityPerformanceRoute([
        '.github/governance/automerge-base-gate.mjs',
        'scripts/evidence-policy-entry.mjs',
        'docs/process/DEVELOPMENT_AUTOMATION.md',
      ]),
    ).toEqual({
      dependencyAudit: false,
      applicationSecurity: false,
      performance: false,
    });
  });

  it('产品运行时代码触发应用安全和性能', () => {
    expect(securityPerformanceRoute(['packages/core-service/src/core.ts'])).toEqual({
      dependencyAudit: false,
      applicationSecurity: true,
      performance: true,
    });
  });

  it('依赖变化同时触发三类风险检查', () => {
    expect(securityPerformanceRoute(['pnpm-lock.yaml'])).toEqual({
      dependencyAudit: true,
      applicationSecurity: true,
      performance: true,
    });
  });

  it('安全或性能工作流自身变化会实跑对应套件', () => {
    expect(securityPerformanceRoute(['.github/workflows/security.yml'])).toMatchObject({
      applicationSecurity: true,
    });
    expect(securityPerformanceRoute(['.github/workflows/performance.yml'])).toMatchObject({
      performance: true,
    });
  });
});

describe('重型桌面验证精确路由', () => {
  it('普通规划页面不再触发Windows真实拼音和三平台体验', () => {
    expect(
      riskPlan(['apps/desktop/renderer/src/features/planning/idea-capsule-panel.tsx']),
    ).toMatchObject({
      windowsIme: false,
      platformExperience: false,
    });
  });

  it('正文编辑器变化继续触发Windows真实拼音和三平台体验', () => {
    expect(
      riskPlan(['apps/desktop/renderer/src/features/writing/writing-workbench-view.tsx']),
    ).toMatchObject({
      windowsIme: true,
      platformExperience: true,
    });
  });

  it('治理和Evidence变化触发release audit，纯产品实现不触发', () => {
    expect(riskPlan(['.github/workflows/quality.yml']).releaseAudit).toBe(true);
    expect(riskPlan(['docs/test-evidence/M11-05/summary.md']).releaseAudit).toBe(true);
    expect(riskPlan(['packages/core-service/src/core.ts']).releaseAudit).toBe(false);
  });
});

describe('Evidence收口复用完整Quality', () => {
  const completeRun = {
    id: 100,
    status: 'completed',
    conclusion: 'success',
  };
  const jobs = [
    { name: 'quality / quality', status: 'completed', conclusion: 'success' },
    { name: 'quality-core / static-checks', status: 'completed', conclusion: 'success' },
    {
      name: 'quality-core / product-tests',
      status: 'completed',
      conclusion: 'success',
      steps: [
        {
          name: 'Run product tests with coverage',
          status: 'completed',
          conclusion: 'success',
        },
      ],
    },
    {
      name: 'quality-core / desktop-e2e',
      status: 'completed',
      conclusion: 'success',
      steps: [
        {
          name: 'Run Electron E2E and capture diagnostics',
          status: 'completed',
          conclusion: 'success',
        },
      ],
    },
  ];

  it('只复用真正执行过产品测试、覆盖率和Electron E2E的完整Quality', () => {
    expect(fullQualityRunPassed(completeRun, jobs)).toBe(true);
    const missingE2e = jobs.map((job) =>
      job.name === 'quality-core / desktop-e2e'
        ? {
            ...job,
            steps: [
              {
                name: 'Run Electron E2E and capture diagnostics',
                status: 'completed',
                conclusion: 'skipped',
              },
            ],
          }
        : job,
    );
    expect(fullQualityRunPassed(completeRun, missingE2e)).toBe(false);
  });

  it('任务标记采用精确HTML格式', () => {
    expect(taskIdFromPullBody('<!-- worldforge-task: M10-23 -->')).toBe('M10-23');
    expect(taskIdFromPullBody('worldforge-task: M10-23')).toBeNull();
  });
});

it('当前Quality与独立验证不读取历史状态', async () => {
  const { readFile } = await import('node:fs/promises');
  const quality = await readFile('.github/workflows/quality.yml', 'utf8');
  expect(quality).toContain('scripts/evidence-policy-entry.mjs verify-pr');
  expect(quality).not.toContain('scripts/verified-evidence-scan.mjs');
  expect(quality).not.toContain('scripts/ready-closure-route.mjs');
  const main = await readFile('scripts/main-verification.mjs', 'utf8');
  const publish = main.slice(main.indexOf('async function publishStatus()'));
  expect(publish).not.toContain('validateTaskVerificationBinding');
  expect(publish).not.toContain('taskVerificationStatusPayload');
});

it('自动主线验证只请求一次独立同步，不授予分支写权限', async () => {
  const { readFile } = await import('node:fs/promises');
  const { parseWorkflowDocument } = await import('../../scripts/workflow-structure-policy.mjs');
  const load = async (file: string) =>
    parseWorkflowDocument(file, await readFile('.github/workflows/' + file, 'utf8'));
  const request = (await load('main-verification.yml')).jobs['request-integration-sync'];
  expect(request.needs).toBe('main-verification');
  expect(request.if).toContain("needs.main-verification.result == 'success'");
  expect(request.if).toContain("github.actor == 'github-actions[bot]'");
  expect(request.permissions).toEqual({ actions: 'write' });
  expect(request.steps.at(-1).run).toContain('work-synchronization.yml/dispatches');
  const sync = (await load('work-synchronization.yml')).jobs.synchronize;
  expect(sync.if).toContain("github.event.workflow_run.actor.login != 'github-actions[bot]'");
  expect(sync.if).toContain("github.event_name == 'workflow_dispatch'");
});
