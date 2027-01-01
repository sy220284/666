export function issueTypeLabel(issueType: string): string {
  const known: Readonly<Record<string, string>> = {
    continuity: '前后文连续性',
    character_arc: '人物成长线',
    terminology: '专名与术语',
    timeline: '时间线',
    foreshadowing: '伏笔',
    rhythm: '写作统计',
    'semantic.canon': '故事事实与世界规则',
    'semantic.knowledge': '人物知情范围',
    'semantic.continuity': '剧情连续性',
    'semantic.character_motivation': '人物行为动机',
    'semantic.causal_gap': '剧情因果',
    'semantic.arc': '人物成长线',
    'semantic.foreshadow_leak': '伏笔提前揭露',
    'semantic.intent_omission': '本章创作计划遗漏',
    'semantic.payoff': '铺垫与兑现',
    'semantic.hook': '继续阅读的期待',
    'semantic.pacing': '信息推进与节奏',
    'semantic.repetition': '情节或文字重复',
    'semantic.voice': '叙述声音与文风',
    'semantic.opening': '开篇吸引力',
  };
  return known[issueType] ?? issueType.replaceAll('_', ' ');
}
