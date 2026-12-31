import { describe, expect, it } from 'vitest';

import {
  buildStyleTransferInstruction,
  isReferenceAuthorDestination,
  referenceAuthorEntries,
} from '../../apps/desktop/renderer/src/features/reference-assets/reference-assets-model.js';

describe('原图快捷入口', () => {
  it('保留八个入口的名称和顺序', () => {
    expect(referenceAuthorEntries.map((entry) => entry.label)).toEqual([
      '灵感记录',
      '设定管理',
      '角色库',
      '场景库',
      '剧情结构',
      '文风管理',
      '风格迁移',
      '作品评估',
    ]);
    expect(new Set(referenceAuthorEntries.map((entry) => entry.id)).size).toBe(8);
    expect(referenceAuthorEntries.every((entry) => isReferenceAuthorDestination(entry.id))).toBe(
      true,
    );
    expect(isReferenceAuthorDestination('unknown')).toBe(false);
    expect(isReferenceAuthorDestination(null)).toBe(false);
  });
});

describe('风格迁移约束', () => {
  const profile = { name: '冷峻叙事', instructions: ['短句为主', '减少解释性心理描写'] };

  it('真实继承已保存文风，同时明确只改表达不改故事', () => {
    const result = buildStyleTransferInstruction(profile, '保留人物口头禅');
    expect(result).toContain('冷峻叙事');
    expect(result).toContain('短句为主');
    expect(result).toContain('减少解释性心理描写');
    expect(result).toContain('不新增或删除故事事实');
    expect(result).toContain('保留人物口头禅');
    expect(profile.instructions).toEqual(['短句为主', '减少解释性心理描写']);
  });

  it('没有明确文风时不生成空任务', () => {
    expect(() => buildStyleTransferInstruction(null, '')).toThrow('先保存当前文风');
    expect(() => buildStyleTransferInstruction({ name: '未完成', instructions: [] }, '')).toThrow(
      '先保存当前文风',
    );
  });

  it('只接受可容纳的完整约束，不截断保留要求', () => {
    expect(() => buildStyleTransferInstruction(profile, '长'.repeat(8_000))).toThrow('过长');
    expect(buildStyleTransferInstruction(profile, '  \n ')).not.toContain('补充要求');
  });
});
