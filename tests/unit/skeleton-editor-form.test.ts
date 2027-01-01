import type { SkeletonCandidateOutput } from '@worldforge/contracts';
import { describe, expect, it } from 'vitest';

import { readSkeletonForm } from '../../apps/desktop/renderer/src/features/writing/skeleton-editor-form.js';

const original: SkeletonCandidateOutput = {
  tendency: '悬疑',
  endingHook: '旧钩子',
  titleSuggestion: '旧标题',
  risks: ['旧风险'],
  beats: [
    {
      beatId: 'fixed-beat',
      order: 1,
      event: '旧事件',
      cause: '旧原因',
      consequence: '旧结果',
      informationReleased: ['旧信息'],
      characterIntentions: [{ characterId: 'hero', intention: '旧意图' }],
      transitionToNext: '旧过渡',
    },
  ],
};

function editFields() {
  const data = new FormData();
  for (const [key, value] of Object.entries({
    titleSuggestion: '新标题',
    tendency: '冷静',
    endingHook: '幕布后出现另一人',
    'risk-0': '',
    'risk-1': '不要暴露身份',
    'beat-0-order': '2',
    'beat-0-event': '故意输掉比赛',
    'beat-0-cause': '引出敌人联络者',
    'beat-0-consequence': '敌人误判实力',
    'beat-0-transition': '',
    'beat-0-release-0': '',
    'beat-0-release-1': '只公开比赛结果',
    'beat-0-character-0': 'hero',
    'beat-0-intention-0': '留下诱饵',
    'beat-0-character-1': 'enemy',
    'beat-0-intention-1': '追踪主角',
  })) {
    data.set(key, value);
  }
  return data;
}

describe('作者完整骨架编辑表单', () => {
  it('保存全部修订，保持场景身份并允许添加和移除多值字段', () => {
    const result = readSkeletonForm(original, editFields());
    expect(result).toEqual({
      ok: true,
      payload: {
        titleSuggestion: '新标题',
        tendency: '冷静',
        endingHook: '幕布后出现另一人',
        risks: ['不要暴露身份'],
        beats: [
          {
            beatId: 'fixed-beat',
            order: 2,
            event: '故意输掉比赛',
            cause: '引出敌人联络者',
            consequence: '敌人误判实力',
            informationReleased: ['只公开比赛结果'],
            characterIntentions: [
              { characterId: 'hero', intention: '留下诱饵' },
              { characterId: 'enemy', intention: '追踪主角' },
            ],
          },
        ],
      },
    });
    expect(original.beats[0]?.event).toBe('旧事件');
  });

  it('允许留空倾向、结尾和场景因果，不替作者补写', () => {
    const data = editFields();
    for (const key of ['tendency', 'endingHook', 'beat-0-cause', 'beat-0-consequence'])
      data.set(key, '');
    expect(readSkeletonForm(original, data)).toMatchObject({
      ok: true,
      payload: { tendency: '', endingHook: '', beats: [{ cause: '', consequence: '' }] },
    });
  });

  it('拒绝缺失字段、非法顺序、未填写完整的人物意图和空事件', () => {
    for (const [key, value] of [
      ['beat-0-cause', null],
      ['beat-0-order', '1.5'],
      ['beat-0-intention-1', ''],
      ['beat-0-event', '  '],
    ] as const) {
      const data = editFields();
      if (value === null) data.delete(key);
      else data.set(key, value);
      expect(readSkeletonForm(original, data).ok).toBe(false);
    }
  });
});
