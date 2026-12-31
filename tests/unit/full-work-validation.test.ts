import { readFile } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';

const repositoryFile = (path: string): URL => new URL(`../../${path}`, import.meta.url);

describe('work全量验证与依赖安全覆盖', () => {
  it('固定高危传递依赖到已修复版本', async () => {
    const workspace = parseYaml(await readFile(repositoryFile('pnpm-workspace.yaml'), 'utf8')) as {
      overrides: Record<string, string>;
    };
    expect(workspace.overrides).toMatchObject({
      '@electron/asar': '4.3.4',
      '@xmldom/xmldom': '0.9.12',
      'brace-expansion': '5.1.6',
      'cross-spawn': '7.1.2',
      '@electron/asar>glob': '15.0.20',
      'minimatch@11': '11.0.31',
      'semver@6': '6.3.2',
      'semver@7': '7.8.6',
      nanoid: '3.3.20',
      'prosemirror-model': '1.26.0',
      'prosemirror-transform': '1.14.0',
      'prosemirror-view': '1.46.0',
      'source-map-js': '1.3.0',
      undici: '7.30.5',
      vite: '8.4.6',
      zod: '4.6.7',
    });
  });

  it('keeps ProseMirror node and transaction classes in one package instance', async () => {
    const lock = parseYaml(await readFile(repositoryFile('pnpm-lock.yaml'), 'utf8')) as {
      packages: Record<string, unknown>;
    };
    for (const dependency of [
      'prosemirror-model',
      'prosemirror-transform',
      'prosemirror-state',
      'prosemirror-view',
    ]) {
      expect(
        Object.keys(lock.packages).filter((key) => key.startsWith(`${dependency}@`)),
      ).toHaveLength(1);
    }
  });

  it('同步直接安全依赖和对应同版本运行时', async () => {
    for (const manifest of [
      'package.json',
      'apps/desktop/main/package.json',
      'apps/desktop/preload/package.json',
    ]) {
      const data = JSON.parse(await readFile(repositoryFile(manifest), 'utf8')) as {
        devDependencies: Record<string, string>;
      };
      expect(data.devDependencies.electron).toBe('45.8.3');
    }
    const editor = JSON.parse(
      await readFile(repositoryFile('packages/editor-core/package.json'), 'utf8'),
    ) as { dependencies: Record<string, string> };
    expect(editor.dependencies).toMatchObject({
      '@tiptap/core': '3.35.3',
      '@tiptap/pm': '3.35.3',
    });
    const contracts = JSON.parse(
      await readFile(repositoryFile('packages/contracts/package.json'), 'utf8'),
    ) as { dependencies: Record<string, string> };
    expect(contracts.dependencies.zod).toBe('4.6.7');
    const root = JSON.parse(await readFile(repositoryFile('package.json'), 'utf8')) as {
      devDependencies: Record<string, string>;
    };
    expect(root.devDependencies).toMatchObject({
      '@electron/asar': '4.3.4',
      '@vitest/coverage-v8': '5.1.2',
      eslint: '10.17.0',
      fflate: '0.8.4',
      'typescript-eslint': '8.79.0',
      vitest: '5.1.2',
    });
    const core = JSON.parse(
      await readFile(repositoryFile('packages/core-service/package.json'), 'utf8'),
    ) as { dependencies: Record<string, string> };
    expect(core.dependencies.fflate).toBe('0.8.4');
  });

  it('提供指定ref的完整手动验证入口', async () => {
    const source = await readFile(
      repositoryFile('.github/workflows/full-work-validation.yml'),
      'utf8',
    );
    const workflow = parseYaml(source) as {
      on: {
        workflow_dispatch: {
          inputs: Record<string, unknown>;
        };
      };
      jobs: Record<
        string,
        {
          uses?: string;
          steps?: Array<{ name?: string; run?: string }>;
        }
      >;
    };

    expect(workflow.on.workflow_dispatch.inputs).toHaveProperty('ref');
    expect(workflow.on.workflow_dispatch.inputs).toHaveProperty('package_smoke');
    expect(workflow.on.workflow_dispatch.inputs).toHaveProperty('windows_ime');
    expect(workflow.jobs.quality.uses).toBe('./.github/workflows/quality-core.yml');
    expect(workflow.jobs).toHaveProperty('governance');
    expect(workflow.jobs).toHaveProperty('security');
    expect(workflow.jobs).toHaveProperty('performance');
    expect(workflow.jobs).toHaveProperty('windows-native-ime');
    expect(workflow.jobs).toHaveProperty('summary');

    const governanceCommands = (workflow.jobs.governance.steps ?? [])
      .map((step) => step.run ?? '')
      .join('\n');
    expect(governanceCommands).toContain('automation-layout-policy.mjs');
    expect(governanceCommands).toContain('pnpm ci:policy');
    expect(governanceCommands).toContain('scripts/evidence-policy-entry.mjs verify-pr');
    expect(governanceCommands).not.toContain('scripts/verified-evidence-scan.mjs');
    expect(governanceCommands).toContain('pnpm ci:ruleset');
    expect(governanceCommands).toContain('ruleset-report.json');

    const securityCommands = (workflow.jobs.security.steps ?? [])
      .map((step) => step.run ?? '')
      .join('\n');
    expect(securityCommands).toContain('pnpm audit --audit-level=high');
    expect(securityCommands).toContain('scan-secrets.mjs --history');
    expect(securityCommands).toContain('pnpm test:security');
  });
});
