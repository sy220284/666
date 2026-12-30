export const rewritePresets = [
  {
    label: '保留剧情重写',
    instruction: '保留：事件次序、人物动机、结果、信息揭露。允许：重写语言及叙述组织，不增加剧情。',
  },
  {
    label: '仅润色语言',
    instruction: '保留：事实、行为、对白意图及叙事视角。允许：调整病句、措辞和节奏，不新增内容。',
  },
  {
    label: '增强情绪',
    instruction: '保留：人物行为、目标、关系与结果。允许：调整情感层次、动作细节和内心表达。',
  },
  {
    label: '压缩冗余',
    instruction: '保留：关键线索、有效信息、转折与人物声音。允许：删除重复叙述和无推进内容。',
  },
  {
    label: '增强画面感',
    instruction: '保留：场景事实、物品位置和人物行为。允许：补充与现有场景一致的感官及动作细节。',
  },
  {
    label: '优化人物对话',
    instruction: '保留：说话者、对白目的、信息边界和剧情结果。允许：改善措辞及人物语言差异。',
  },
  {
    label: '减少模板化表达',
    instruction: '保留：叙述者口吻、事件和自然留白。允许：减少空泛总结、重复句式和机械修辞。',
  },
  {
    label: '局部逻辑修复',
    instruction:
      '保留：无关内容与既定剧情。允许：仅处理下面指定的矛盾，依据已确认事实修正，不补造设定。',
  },
  {
    label: '叙事视角转换',
    instruction:
      '保留：事件、时间、地点与人物作用。允许：按下面指定的新视点调整叙述，严格限制角色知情。',
  },
] as const;

export function appendRewritePreset(instruction: string, presetIndex: number): string {
  const preset = rewritePresets[presetIndex];
  if (!preset) return instruction;
  const priorPresets = new Set<string>(rewritePresets.map((item) => item.instruction));
  const custom = instruction
    .split('\n')
    .filter((line) => !priorPresets.has(line))
    .join('\n')
    .trimEnd();
  const next = [custom, preset.instruction].filter(Boolean).join('\n');
  return next.length <= 8_000 ? next : instruction;
}
