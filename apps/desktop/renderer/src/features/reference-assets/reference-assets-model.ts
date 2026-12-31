import type { WorkbenchIconName } from '../../components/workbench-icon.js';

export const referenceAuthorEntries = [
  { id: 'inspiration', label: '灵感记录', icon: 'lightbulb', hint: '随手记下想法，继续展开。' },
  { id: 'settings-management', label: '设定管理', icon: 'canon', hint: '人物、物品与世界规则。' },
  { id: 'characters', label: '角色库', icon: 'book', hint: '整理角色与已确认事实。' },
  { id: 'scenes', label: '场景库', icon: 'research', hint: '安排每章的场景与地点。' },
  { id: 'plot', label: '剧情结构', icon: 'plan', hint: '组织大纲、目标与转折。' },
  { id: 'style', label: '文风管理', icon: 'write', hint: '保存文风与参考样章。' },
  { id: 'style-transfer', label: '风格迁移', icon: 'sparkle', hint: '保留故事，调整表达。' },
  { id: 'evaluation', label: '作品评估', icon: 'check', hint: '检查定稿，回看节奏与批注。' },
] as const satisfies readonly {
  readonly id: string;
  readonly label: string;
  readonly icon: WorkbenchIconName;
  readonly hint: string;
}[];

export type ReferenceAuthorDestination = (typeof referenceAuthorEntries)[number]['id'];
export type ReferenceAssetsDestination =
  ReferenceAuthorDestination | 'materials' | 'knowledge' | 'projects';

export function isReferenceAuthorDestination(value: unknown): value is ReferenceAuthorDestination {
  return referenceAuthorEntries.some((entry) => entry.id === value);
}

export function buildStyleTransferInstruction(
  profile: { readonly name: string; readonly instructions: readonly string[] } | null,
  supplement: string,
): string {
  const instructions = profile?.instructions.map((line) => line.trim()).filter(Boolean) ?? [];
  if (!profile || !instructions.length) throw new Error('请先保存当前文风，再进行风格迁移。');
  const result = [
    `将选中正文的表达调整为已保存文风“${profile.name}”。`,
    '必须保留：故事事实、事件次序、人物动机与关系、对白意图、信息揭示范围、叙事视角、伏笔及结局。',
    '只调整措辞、句式、描写与叙述节奏；不新增或删除故事事实，不改变人物行为和情节结果。',
    ...instructions,
    ...(supplement.trim() ? [`补充要求：${supplement.trim()}`] : []),
  ].join('\n');
  if (result.length > 8_000) throw new Error('文风与补充要求过长，请精简后重试。');
  return result;
}
