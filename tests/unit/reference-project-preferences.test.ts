import { describe, expect, it } from 'vitest';

import {
  AppSettingsSchema,
  AppSettingsUpdateSchema,
  DEFAULT_APP_SETTINGS,
} from '../../packages/contracts/src/app-data.js';

const projectId = '11111111-1111-4111-8111-111111111111';

const stages = ['inspiration', 'planning', 'writing', 'review', 'delivery'];

describe('作品分类与创作流程偏好', () => {
  it('为旧版设置提供空偏好，原有设置保持不变', () => {
    const oldSettings = { ...DEFAULT_APP_SETTINGS };
    Reflect.deleteProperty(oldSettings, 'projectPreferences');
    expect(AppSettingsSchema.parse(oldSettings)).toMatchObject({
      themeId: oldSettings.themeId,
      projectPreferences: [],
    });
  });

  it('接受单作品分类和流程的增量保存', () => {
    expect(
      AppSettingsUpdateSchema.safeParse({
        projectPreference: { projectId, category: 'novel', workflowStages: stages },
      }).success,
    ).toBe(true);
    expect(
      AppSettingsUpdateSchema.safeParse({ projectPreference: { projectId, category: null } })
        .success,
    ).toBe(true);
    expect(
      AppSettingsUpdateSchema.safeParse({
        projectPreference: { projectId, workflowStages: ['writing', 'review', 'delivery'] },
      }).success,
    ).toBe(true);
  });

  it.each([
    { projectId: 'not-a-project', category: 'novel' },
    { projectId, category: 'demo' },
    { projectId },
    { projectId, workflowStages: [] },
    { projectId, workflowStages: ['writing', 'delivery'] },
    { projectId, workflowStages: ['review', 'writing', 'delivery'] },
    { projectId, workflowStages: ['writing', 'review', 'review', 'delivery'] },
    { projectId, workflowStages: ['review', 'delivery', 'auto-publish'] },
    { projectId, category: 'novel', execute: true },
  ])('拒绝无效偏好或绕过复盘的流程 %j', (projectPreference) => {
    expect(AppSettingsUpdateSchema.safeParse({ projectPreference }).success).toBe(false);
  });

  it('拒绝整体替换偏好列表与未知字段，避免覆盖其他作品', () => {
    expect(
      AppSettingsUpdateSchema.safeParse({
        projectPreferences: [{ projectId, category: 'novel' }],
      }).success,
    ).toBe(false);
    expect(
      AppSettingsSchema.safeParse({
        ...DEFAULT_APP_SETTINGS,
        projectPreferences: [{ projectId, category: 'novel', autoGenerate: true }],
      }).success,
    ).toBe(false);
  });

  it('拒绝重复作品和超出容量的记录', () => {
    const entry = { projectId, category: 'novel' };
    expect(
      AppSettingsSchema.safeParse({
        ...DEFAULT_APP_SETTINGS,
        projectPreferences: [entry, entry],
      }).success,
    ).toBe(false);
    expect(
      AppSettingsSchema.safeParse({
        ...DEFAULT_APP_SETTINGS,
        projectPreferences: Array.from({ length: 1025 }, () => entry),
      }).success,
    ).toBe(false);
  });
});
