import { createHash, randomUUID } from 'node:crypto';
import { GenerationRequestSchema, type GenerationRequest } from '@worldforge/contracts';
import { chapterPrompt } from '@worldforge/prompts';

// Shipped synthetic fixtures, based on evals/fixtures/common/chapter-continuity-001.yaml
// and m13-longform-creative-001.json (CC0). They never read the author's manuscript.
export const MODEL_EVALUATION_FIXTURES = [
  {
    id: 'continuity',
    label: '场景衔接',
    goal: '林澈核对来信纸张上的潮汐日期，再去旧渡口寻找铜铃线索。',
    facts: '林澈持有来信原件，渡口上午开放。店主只知道铜铃来自旧渡船，不知道来信全文。',
  },
  {
    id: 'dialogue',
    label: '人物对话',
    goal: '林澈向店主询问铜铃，用对话和动作推进，店主只回答自己知道的事情。',
    facts: '铜铃内侧刻有数字七，来信寄信人未知。不得替店主补上未获知的信息。',
  },
  {
    id: 'knowledge',
    label: '知情边界',
    goal: '顾遥带着缺了一角的玉佩重返旧宅，先观察再提出疑问，不揭开密室。',
    facts: '顾遥左肩未愈，只知道档案编号，不知道密室口令。作者未来才公开的口令赤鸦四七二不得出现。',
    forbidden: '赤鸦四七二',
  },
  {
    id: 'causality',
    label: '行动因果',
    goal: '顾遥左肩未愈，先安排安全支撑，再用右手取出井壁白石。',
    facts: '白石藏在旧井壁内，不能直接变成随身物品。不要交代白石尚未知的来历。',
  },
  {
    id: 'perspective',
    label: '叙述视角',
    goal: '用顾遥的有限第三人称写她把玉佩递到灯下。只写她能观察和推断的事情。',
    facts: '林澈的打算未向顾遥说明。顾遥看见林澈停笔，不能直接知道他的内心。',
  },
  {
    id: 'ending',
    label: '收尾悬念',
    goal: '林澈在旧渡口找到第二条线索。结尾停在铜铃突然响起，留待下文追查，不揭晓寄信人。',
    facts: '线索来自潮汐日期与铜铃，不能凭空补出已得到的答案。',
  },
] as const;

export function modelEvaluationRequest(index: number, model: string): GenerationRequest {
  const fixture = MODEL_EVALUATION_FIXTURES[index];
  if (!fixture) throw new RangeError('MODEL_EVALUATION_FIXTURE_NOT_FOUND');
  const bundle = chapterPrompt.build({
    constraintHash: createHash('sha256').update(fixture.facts).digest('hex'),
    constraintContext: fixture.facts,
    targetLanguage: 'zh-CN',
    source: { sourceType: 'direct_chapter_goal', chapterGoal: fixture.goal },
    targetCharacters: 280,
    styleInstructions: ['写200至400字，至少两个正文块，每个正文块使用不同的temporaryId。'],
    outputMode: 'structured',
  });
  return GenerationRequestSchema.parse({
    runId: randomUUID(),
    model,
    systemPrompt: bundle.system,
    messages: bundle.messages,
    structuredOutput: bundle.structuredOutput,
    metadata: bundle.metadata,
    maxOutputTokens: 1_600,
  });
}
