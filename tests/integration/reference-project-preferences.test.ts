import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { openAppRuntime } from '../../packages/core-service/src/app-runtime.js';

const temporaryDirectories: string[] = [];
afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true })),
  );
});

async function setup() {
  const root = await mkdtemp(path.join(tmpdir(), 'worldforge-project-preferences-'));
  temporaryDirectories.push(root);
  const config = {
    databasePath: path.join(root, 'app.sqlite'),
    migrationsDirectory: 'migrations/app',
    recoveryDirectory: path.join(root, 'recovery'),
    appVersion: '1.1.0',
  };
  return { config, runtime: await openAppRuntime(config) };
}

describe('本地作品偏好持久化', () => {
  it('旧版数据库缺少新字段时仍保持原设置，首次保存补全偏好', async () => {
    const { config, runtime } = await setup();
    const legacy = { ...runtime.appSettings.get().settings, themeId: 'theme-b' };
    Reflect.deleteProperty(legacy, 'projectPreferences');
    await runtime.database.write(randomUUID(), (database) => {
      database
        .prepare('INSERT INTO app_settings(key, value_json, updated_at) VALUES(?, ?, ?)')
        .run('application_preferences', JSON.stringify(legacy), '2026-12-30T00:00:00.000Z');
    });
    await runtime.close();
    const reopened = await openAppRuntime(config);
    expect(reopened.appSettings.get()).toMatchObject({
      source: 'stored',
      settings: { schemaVersion: 1, themeId: 'theme-b', projectPreferences: [] },
    });
    const projectId = randomUUID();
    await reopened.appSettings.update(randomUUID(), {
      projectPreference: { projectId, category: 'setting' },
    });
    expect(reopened.appSettings.get().settings).toMatchObject({
      themeId: 'theme-b',
      projectPreferences: [{ projectId, category: 'setting' }],
    });
    await reopened.close();
  });

  it('并行修改不同字段和作品时不互相覆盖，关闭后仍能恢复', async () => {
    const { config, runtime } = await setup();
    const projectId = randomUUID();
    const secondProject = randomUUID();
    await Promise.all([
      runtime.appSettings.update(randomUUID(), {
        projectPreference: { projectId, category: 'novel' },
      }),
      runtime.appSettings.update(randomUUID(), {
        projectPreference: { projectId, workflowStages: ['writing', 'review', 'delivery'] },
      }),
      runtime.appSettings.update(randomUUID(), {
        projectPreference: { projectId: secondProject, category: 'script' },
      }),
      runtime.appSettings.update(randomUUID(), { reduceMotion: true }),
    ]);
    expect(runtime.appSettings.get().settings).toMatchObject({
      reduceMotion: true,
      projectPreferences: [
        { projectId, category: 'novel', workflowStages: ['writing', 'review', 'delivery'] },
        { projectId: secondProject, category: 'script' },
      ],
    });
    await runtime.close();
    const reopened = await openAppRuntime(config);
    expect(reopened.appSettings.get().settings.projectPreferences).toHaveLength(2);
    await reopened.appSettings.update(randomUUID(), {
      projectPreference: { projectId, category: null },
    });
    expect(reopened.appSettings.get().settings.projectPreferences[0]).toEqual({
      projectId,
      category: null,
      workflowStages: ['writing', 'review', 'delivery'],
    });
    const reset = await reopened.appSettings.reset(randomUUID());
    expect(reset.settings.reduceMotion).toBe(false);
    expect(reset.settings.projectPreferences).toEqual([
      { projectId, category: null, workflowStages: ['writing', 'review', 'delivery'] },
      { projectId: secondProject, category: 'script' },
    ]);
    await reopened.close();
    const afterReset = await openAppRuntime(config);
    expect(afterReset.appSettings.get().settings.projectPreferences).toEqual(
      reset.settings.projectPreferences,
    );
    await afterReset.close();
  });

  it('非法顺序被拒绝且不改动已保存流程', async () => {
    const { runtime } = await setup();
    const projectId = randomUUID();
    await runtime.appSettings.update(randomUUID(), {
      projectPreference: { projectId, category: 'world' },
    });
    await expect(
      runtime.appSettings.update(randomUUID(), {
        projectPreference: { projectId, workflowStages: ['delivery', 'review'] },
      }),
    ).rejects.toThrow();
    expect(runtime.appSettings.get().settings.projectPreferences).toEqual([
      { projectId, category: 'world' },
    ]);
    await runtime.close();
  });
});

it('keeps publication presets local to one project and rejects unsafe file names without overwriting', async () => {
  const { config, runtime } = await setup();
  const projectId = randomUUID();
  const preset = {
    name: '编辑审稿',
    format: 'docx' as const,
    versionIds: [randomUUID()],
    fileName: '校对稿',
    followFinals: false,
  };
  try {
    await runtime.appSettings.update(randomUUID(), {
      projectPreference: { projectId, publicationPresets: [preset] },
    });
    await runtime.appSettings.update(randomUUID(), {
      projectPreference: { projectId, category: 'novel' },
    });
    await expect(
      runtime.appSettings.update(randomUUID(), {
        projectPreference: {
          projectId,
          publicationPresets: [{ ...preset, fileName: '../unsafe' }],
        },
      }),
    ).rejects.toThrow();
  } finally {
    await runtime.close();
  }
  const reopened = await openAppRuntime(config);
  try {
    expect(reopened.appSettings.get().settings.projectPreferences).toEqual([
      { projectId, category: 'novel', publicationPresets: [preset] },
    ]);
  } finally {
    await reopened.close();
  }
});
