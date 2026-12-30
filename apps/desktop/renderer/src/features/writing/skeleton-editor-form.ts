import { SkeletonCandidateOutputSchema, type SkeletonCandidateOutput } from '@worldforge/contracts';

type SkeletonFormResult =
  | { readonly ok: true; readonly payload: SkeletonCandidateOutput }
  | { readonly ok: false; readonly message: string };

function field(form: Pick<FormData, 'get'>, name: string): string {
  const value = form.get(name);
  if (typeof value !== 'string') throw new Error('骨架修订表单缺少字段，请重新打开后再保存。');
  return value.trim();
}

function listFields(form: Pick<FormData, 'get'>, prefix: string, existingCount: number): string[] {
  // Each existing item plus a blank row for one new item. Clearing a row
  // explicitly removes it; separate rows preserve multiline descriptions.
  return Array.from({ length: existingCount + 1 }, (_, index) =>
    field(form, `${prefix}-${index}`),
  ).filter(Boolean);
}

export function readSkeletonForm(
  original: SkeletonCandidateOutput,
  form: Pick<FormData, 'get'>,
): SkeletonFormResult {
  try {
    const titleSuggestion = field(form, 'titleSuggestion');
    const result = SkeletonCandidateOutputSchema.safeParse({
      ...(titleSuggestion ? { titleSuggestion } : {}),
      tendency: field(form, 'tendency'),
      endingHook: field(form, 'endingHook'),
      risks: listFields(form, 'risk', original.risks.length),
      beats: original.beats.map((beat, index) => {
        const prefix = `beat-${index}`;
        const transitionToNext = field(form, `${prefix}-transition`);
        return {
          beatId: beat.beatId,
          order: Number(field(form, `${prefix}-order`)),
          event: field(form, `${prefix}-event`),
          cause: field(form, `${prefix}-cause`),
          consequence: field(form, `${prefix}-consequence`),
          ...(transitionToNext ? { transitionToNext } : {}),
          informationReleased: listFields(
            form,
            `${prefix}-release`,
            beat.informationReleased.length,
          ),
          characterIntentions: Array.from(
            { length: beat.characterIntentions.length + 1 },
            (_, intentionIndex) => ({
              characterId: field(form, `${prefix}-character-${intentionIndex}`),
              intention: field(form, `${prefix}-intention-${intentionIndex}`),
            }),
          ).filter((item) => item.characterId || item.intention),
        };
      }),
    });
    return result.success
      ? { ok: true, payload: result.data }
      : {
          ok: false,
          message:
            '请检查必填的事件、原因、结果、叙事倾向与收尾钩子，场景序号不得重复，人物意图需同时填写人物标识与意图，且所有内容须在长度限制内。',
        };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : '无法读取骨架修订，请重新打开后再保存。',
    };
  }
}
