import {
  ChapterCandidateJsonSchema,
  ChapterCandidateOutputSchema,
  ChapterPromptInputSchema,
  IdeaExploreOutputJsonSchema,
  IdeaExploreOutputSchema,
  IdeaExplorePromptInputSchema,
  JournalAiPromptInputSchema,
  JournalAiSummaryOutputJsonSchema,
  JournalAiSummaryOutputSchema,
  MergePromptInputSchema,
  ProductionChapterPromptInputSchema,
  ProductionChapterPromptInputV1Schema,
  ProductionSkeletonPromptInputSchema,
  RewriteOutputJsonSchema,
  RewriteOutputSchema,
  RewritePromptInputSchema,
  SemanticValidationOutputJsonSchema,
  SemanticValidationOutputLegacyJsonSchema,
  SemanticValidationOutputLegacySchema,
  SemanticValidationOutputSchema,
  SemanticValidationPromptInputSchema,
  SkeletonCandidateBatchJsonSchema,
  SkeletonCandidateBatchOutputSchema,
  SkeletonCandidateJsonSchema,
  SkeletonCandidateOutputSchema,
  SkeletonPromptInputSchema,
  StateExtractionOutputJsonSchema,
  StateExtractionOutputSchema,
  StateExtractionPromptInputSchema,
  type ChapterCandidateOutput,
  type ChapterPromptInput,
  type IdeaExploreOutput,
  type IdeaExplorePromptInput,
  type JournalAiPromptInput,
  type JournalAiSummaryOutput,
  type MergePromptInput,
  type ProductionChapterPromptInput,
  type ProductionChapterPromptInputV1,
  type ProductionSkeletonPromptInput,
  type RewriteOutput,
  type RewritePromptInput,
  type SemanticValidationOutput,
  type SemanticValidationPromptInput,
  type SkeletonCandidateBatchOutput,
  type SkeletonCandidateOutput,
  type SkeletonPromptInput,
  type StateExtractionOutput,
  type StateExtractionPromptInput,
} from '@worldforge/contracts';

import {
  definePrompt,
  withPromptIdentity,
  type PromptBundle,
  type PromptIdentity,
} from './types.js';

export const SKELETON_SPIKE_PROMPT_ID = 'm0.spike.skeleton' as const;
export const CHAPTER_SPIKE_PROMPT_ID = 'm0.spike.chapter' as const;
export const SKELETON_PROMPT_ID = 'worldforge.skeleton' as const;
export const CHAPTER_PROMPT_ID = 'worldforge.chapter' as const;
export const REWRITE_PROMPT_ID = 'worldforge.rewrite' as const;
export const MERGE_PROMPT_ID = 'worldforge.merge' as const;
export const VALIDATE_PROMPT_ID = 'worldforge.validate' as const;
export const STATE_EXTRACT_PROMPT_ID = 'worldforge.state-extract' as const;
export const IDEA_EXPLORE_PROMPT_ID = 'worldforge.idea-explore' as const;
export const JOURNAL_SUMMARY_PROMPT_ID = 'worldforge.journal-summarize' as const;

export const SKELETON_SPIKE_PROMPT_IDENTITY = {
  promptId: SKELETON_SPIKE_PROMPT_ID,
  version: 1,
  taskType: 'skeleton',
} as const satisfies PromptIdentity;
export const CHAPTER_SPIKE_PROMPT_IDENTITY = {
  promptId: CHAPTER_SPIKE_PROMPT_ID,
  version: 1,
  taskType: 'chapter',
} as const satisfies PromptIdentity;
export const SKELETON_PROMPT_IDENTITY = {
  promptId: SKELETON_PROMPT_ID,
  version: 1,
  taskType: 'skeleton',
} as const satisfies PromptIdentity;
export const CHAPTER_PROMPT_V1_IDENTITY = {
  promptId: CHAPTER_PROMPT_ID,
  version: 1,
  taskType: 'chapter',
} as const satisfies PromptIdentity;
export const CHAPTER_PROMPT_IDENTITY = {
  promptId: CHAPTER_PROMPT_ID,
  version: 2,
  taskType: 'chapter',
} as const satisfies PromptIdentity;
export const REWRITE_PROMPT_V1_IDENTITY = {
  promptId: REWRITE_PROMPT_ID,
  version: 1,
  taskType: 'rewrite',
} as const satisfies PromptIdentity;
export const REWRITE_PROMPT_IDENTITY = {
  promptId: REWRITE_PROMPT_ID,
  version: 2,
  taskType: 'rewrite',
} as const satisfies PromptIdentity;
export const MERGE_PROMPT_IDENTITY = {
  promptId: MERGE_PROMPT_ID,
  version: 1,
  taskType: 'merge',
} as const satisfies PromptIdentity;
export const VALIDATE_PROMPT_V1_IDENTITY = {
  promptId: VALIDATE_PROMPT_ID,
  version: 1,
  taskType: 'validate',
} as const satisfies PromptIdentity;
export const VALIDATE_PROMPT_V2_IDENTITY = {
  promptId: VALIDATE_PROMPT_ID,
  version: 2,
  taskType: 'validate',
} as const satisfies PromptIdentity;
export const VALIDATE_PROMPT_IDENTITY = {
  promptId: VALIDATE_PROMPT_ID,
  version: 3,
  taskType: 'validate',
} as const satisfies PromptIdentity;
export const STATE_EXTRACT_PROMPT_V1_IDENTITY = {
  promptId: STATE_EXTRACT_PROMPT_ID,
  version: 1,
  taskType: 'state_extract',
} as const satisfies PromptIdentity;
export const STATE_EXTRACT_PROMPT_IDENTITY = {
  promptId: STATE_EXTRACT_PROMPT_ID,
  version: 2,
  taskType: 'state_extract',
} as const satisfies PromptIdentity;
export const IDEA_EXPLORE_PROMPT_IDENTITY = {
  promptId: IDEA_EXPLORE_PROMPT_ID,
  version: 1,
  taskType: 'idea_explore',
} as const satisfies PromptIdentity;
export const JOURNAL_SUMMARY_PROMPT_IDENTITY = {
  promptId: JOURNAL_SUMMARY_PROMPT_ID,
  version: 1,
  taskType: 'journal_summarize',
} as const satisfies PromptIdentity;

export const skeletonSpikePrompt = definePrompt<SkeletonPromptInput, SkeletonCandidateOutput>(
  SKELETON_SPIKE_PROMPT_IDENTITY,
  {
    inputSchema: SkeletonPromptInputSchema,
    outputSchema: SkeletonCandidateOutputSchema,
    supportedModes: ['structured'],
    build(input): PromptBundle {
      const validated = SkeletonPromptInputSchema.parse(input);
      return withPromptIdentity(SKELETON_SPIKE_PROMPT_IDENTITY, validated.constraintHash, {
        system:
          '这是协议验证用骨架Prompt。仅输出符合Schema的章节骨架，不输出整章正文或协议外说明。',
        messages: [
          {
            role: 'user',
            content: JSON.stringify({
              targetLanguage: validated.targetLanguage,
              chapterGoal: validated.chapterGoal,
              requiredBeats: validated.requiredBeats,
              tendency: validated.tendency,
            }),
          },
        ],
        structuredOutput: { name: 'skeleton_candidate_v1', schema: SkeletonCandidateJsonSchema },
      });
    },
  },
);

export const chapterSpikePrompt = definePrompt<ChapterPromptInput, ChapterCandidateOutput>(
  CHAPTER_SPIKE_PROMPT_IDENTITY,
  {
    inputSchema: ChapterPromptInputSchema,
    outputSchema: ChapterCandidateOutputSchema,
    supportedModes: ['text', 'structured'],
    build(input): PromptBundle {
      const validated = ChapterPromptInputSchema.parse(input);
      const structuredOutput =
        validated.outputMode === 'structured'
          ? { name: 'chapter_candidate_v1', schema: ChapterCandidateJsonSchema }
          : undefined;
      return withPromptIdentity(CHAPTER_SPIKE_PROMPT_IDENTITY, validated.constraintHash, {
        system:
          validated.outputMode === 'text'
            ? '这是协议验证用章节Prompt。只输出正文，不输出寒暄、说明或“本章完”。'
            : '这是协议验证用章节Prompt。只输出符合Schema的正文块，不生成Draft Patch。',
        messages: [
          {
            role: 'user',
            content: JSON.stringify({
              targetLanguage: validated.targetLanguage,
              chapterGoal: validated.chapterGoal,
              beats: validated.beats,
              targetCharacters: validated.targetCharacters,
            }),
          },
        ],
        ...(structuredOutput ? { structuredOutput } : {}),
      });
    },
  },
);

export const skeletonPrompt = definePrompt<
  ProductionSkeletonPromptInput,
  SkeletonCandidateBatchOutput
>(SKELETON_PROMPT_IDENTITY, {
  inputSchema: ProductionSkeletonPromptInputSchema,
  outputSchema: SkeletonCandidateBatchOutputSchema,
  supportedModes: ['structured'],
  build(input): PromptBundle {
    const validated = ProductionSkeletonPromptInputSchema.parse(input);
    return withPromptIdentity(SKELETON_PROMPT_IDENTITY, validated.constraintHash, {
      system:
        '你是中文长篇小说结构编辑。只输出符合Schema的章节骨架；覆盖全部必选节拍，说明因果、后果、信息释放和人物意图；禁止输出正文或协议外说明。',
      messages: [
        {
          role: 'user',
          content: JSON.stringify({
            targetLanguage: validated.targetLanguage,
            chapterGoal: validated.chapterGoal,
            requiredBeats: validated.requiredBeats,
            tendency: validated.tendency,
            candidateCount: validated.candidateCount,
            constraints: validated.constraintContext,
          }),
        },
      ],
      structuredOutput: {
        name: 'skeleton_candidate_batch_v1',
        schema: SkeletonCandidateBatchJsonSchema,
      },
    });
  },
});

function chapterBundle(
  validated: ProductionChapterPromptInputV1 | ProductionChapterPromptInput,
  identity: PromptIdentity<'chapter'>,
  system: string,
): PromptBundle {
  return withPromptIdentity(identity, validated.constraintHash, {
    system,
    messages: [
      {
        role: 'user',
        content: JSON.stringify({
          source: validated.source,
          targetLanguage: validated.targetLanguage,
          targetCharacters: validated.targetCharacters,
          styleInstructions: validated.styleInstructions,
          continuation: validated.continuation,
          constraints: validated.constraintContext,
        }),
      },
    ],
    ...(validated.outputMode === 'structured'
      ? {
          structuredOutput: {
            name: 'chapter_candidate_v1',
            schema: ChapterCandidateJsonSchema,
          },
        }
      : {}),
  });
}

export const chapterPromptV1 = definePrompt<ProductionChapterPromptInputV1, ChapterCandidateOutput>(
  CHAPTER_PROMPT_V1_IDENTITY,
  {
    inputSchema: ProductionChapterPromptInputV1Schema,
    outputSchema: ChapterCandidateOutputSchema,
    supportedModes: ['text', 'structured'],
    build(input): PromptBundle {
      const validated = ProductionChapterPromptInputV1Schema.parse(input);
      return chapterBundle(
        validated,
        CHAPTER_PROMPT_V1_IDENTITY,
        validated.outputMode === 'text'
          ? '你是中文长篇小说正文作者。只输出正文，不输出寒暄、说明、Markdown围栏或“本章完”；遵守给定来源和约束，不修改已确认事实。'
          : '你是中文长篇小说正文作者。只输出符合Schema的正文块，不输出说明，不生成Draft Patch。',
      );
    },
  },
);

const chapterExecutionInstructions =
  '遵守全部已确认事实、人物知情边界、作者选定的来源和约束。' +
  '区分已发生事实与authorPlanOnly的拟定剧情；未来安排不能作为人物已知事实。检查人物动机、世界规则的适用条件与代价、事件前置依赖；不得通过虚构已发生事件弥补缺失条件。' +
  '如果来源是完整骨架，按节拍order执行事件、原因、结果和人物意图，按informationReleased控制信息揭示，' +
  '兑现transitionToNext和章末endingHook，遵循tendency；risks是需要规避的问题，不是应写入正文的事件。' +
  'titleSuggestion只用于理解本章方向，不强制输出标题。不得把隐藏动机直接写成其他人物已知信息。' +
  '文风画像中的统计特征仅供参考；按当前场景选择适用的样本，不因不同场景推断全局作者偏好。' +
  '存在续写片段时从片段结尾推进未兑现的节拍，不重复已保存的正文。';

export const chapterPrompt = definePrompt<ProductionChapterPromptInput, ChapterCandidateOutput>(
  CHAPTER_PROMPT_IDENTITY,
  {
    inputSchema: ProductionChapterPromptInputSchema,
    outputSchema: ChapterCandidateOutputSchema,
    supportedModes: ['text', 'structured'],
    build(input): PromptBundle {
      const validated = ProductionChapterPromptInputSchema.parse(input);
      const outputInstructions =
        validated.outputMode === 'text'
          ? '你是中文长篇小说正文作者。只输出正文，不输出寒暄、说明、Markdown围栏或“本章完”。'
          : '你是中文长篇小说正文作者。只输出符合Schema的正文块，不输出说明，不生成Draft Patch。';
      return chapterBundle(
        validated,
        CHAPTER_PROMPT_IDENTITY,
        outputInstructions + chapterExecutionInstructions,
      );
    },
  },
);

function defineRewritePrompt(identity: PromptIdentity<'rewrite'>, system: string) {
  return definePrompt<RewritePromptInput, RewriteOutput>(identity, {
    inputSchema: RewritePromptInputSchema,
    outputSchema: RewriteOutputSchema,
    supportedModes: ['structured'],
    build(input): PromptBundle {
      const validated = RewritePromptInputSchema.parse(input);
      return withPromptIdentity(identity, validated.constraintHash, {
        system,
        messages: [{ role: 'user', content: JSON.stringify(validated) }],
        structuredOutput: { name: 'rewrite_candidate_v1', schema: RewriteOutputJsonSchema },
      });
    },
  });
}

export const rewritePromptV1 = defineRewritePrompt(
  REWRITE_PROMPT_V1_IDENTITY,
  '你是中文小说改写编辑。严格执行改写指令，保留专名、视角、时态和已确认事实，不新增未经请求的剧情事件；只输出符合Schema的替换文本。',
);

export const rewritePrompt = defineRewritePrompt(
  REWRITE_PROMPT_IDENTITY,
  [
    '你是中文小说改写编辑。先辨认作者要求保留的内容、允许调整的内容及选定范围，只修改选中内容。',
    '默认保持事件经过与结果、人物意图、专名、信息揭露顺序、时间、地点和叙事视角；不得新增未经授权的事实。',
    '如果要求仅润色、压缩、增强情绪或对话，则不可以改动事实或行为结果；如果要求转换视角，必须遵守新视点人物的知情界限。',
    '作者要求只修复某个逻辑缺口时，保留无关段落的叙事和语言；避免凭空补造原因、能力或关系。遇到无法凭现有依据解决的矛盾，保留其不确定性。',
    '对照作者的文风样本与当前场景，保留叙述声音、人物语言差异和留白，避免把长短句或对话比例机械统一。',
    '只输出符合Schema的替换文本，不附加复盘内容到小说正文。',
  ].join('\n'),
);

export const mergePrompt = definePrompt<MergePromptInput, ChapterCandidateOutput>(
  MERGE_PROMPT_IDENTITY,
  {
    inputSchema: MergePromptInputSchema,
    outputSchema: ChapterCandidateOutputSchema,
    supportedModes: ['structured'],
    build(input): PromptBundle {
      const validated = MergePromptInputSchema.parse(input);
      return withPromptIdentity(MERGE_PROMPT_IDENTITY, validated.constraintHash, {
        system:
          '你是中文小说融合编辑。融合多个正文候选，保持事件顺序、指代和地点连续，只补必要过渡；禁止把结构骨架当作正文；只输出符合Schema的正文块。',
        messages: [{ role: 'user', content: JSON.stringify(validated) }],
        structuredOutput: { name: 'merge_candidate_v1', schema: ChapterCandidateJsonSchema },
      });
    },
  },
);

function validationPrompt(identity: PromptIdentity<'validate'>, system: string) {
  const legacy = identity.version < 3;
  return definePrompt<SemanticValidationPromptInput, SemanticValidationOutput>(identity, {
    inputSchema: SemanticValidationPromptInputSchema,
    outputSchema: legacy ? SemanticValidationOutputLegacySchema : SemanticValidationOutputSchema,
    supportedModes: ['structured'],
    build(input): PromptBundle {
      const validated = SemanticValidationPromptInputSchema.parse(input);
      return withPromptIdentity(identity, validated.constraintHash, {
        system,
        messages: [{ role: 'user', content: JSON.stringify(validated) }],
        structuredOutput: {
          name: 'semantic_validation_v1',
          schema: legacy
            ? SemanticValidationOutputLegacyJsonSchema
            : SemanticValidationOutputJsonSchema,
        },
      });
    },
  });
}

export const validatePromptV1 = validationPrompt(
  VALIDATE_PROMPT_V1_IDENTITY,
  '你是小说连续性审阅员。只报告有正文或权威事实证据的问题，使用“可能”和“建议核对”等审慎措辞；无证据不得标为高风险；不修改正文或设定。',
);

export const validatePromptV2 = validationPrompt(
  VALIDATE_PROMPT_V2_IDENTITY,
  '你是小说连续性审阅员。确定性规则已先行运行；你只补充无法机械判断的语义问题，包括人物行为或语言偏离已确认设定、使用尚未知情的信息、人物关系无过渡跳变、伏笔提前泄露、世界规则冲突和因果链缺环。每条必须同时引用正文或权威事实证据，使用“可能”和“建议核对”等审慎措辞；无证据不得标为高风险；不修改正文或设定。',
);

export const validatePrompt = validationPrompt(
  VALIDATE_PROMPT_IDENTITY,
  [
    '你是长篇小说创作审阅员，确定性规则已先行运行。逐项检查作者目标、必经场景、人物意图、因果条件、行为结果、信息揭示顺序与后续伏笔是否在本章兑现。',
    '检查语义问题：semantic.canon（事实或世界规则）、semantic.knowledge（人物知情）、semantic.continuity（时间和关系）、semantic.character_motivation（人物动机）、semantic.causal_gap（因果缺环）、semantic.arc（成长缺乏铺垫）、semantic.foreshadow_leak（提前揭露）、semantic.intent_omission（本章明确要求未落实）。',
    '检查阅读体验：semantic.payoff（铺垫与兑现）、semantic.hook（值得追看的问题）、semantic.pacing（信息推进）、semantic.repetition（剧情套路或无效复述）、semantic.voice（文风、视角或人物语言）、semantic.opening（开篇阅读承诺）。不要因为问号、长短句、冲突数量或单个关键词断定质量。',
    '每条须定位本章logicalBlockId并逐字引用其中唯一可定位的非空原文quote；evidenceIds包含该段标识，引用上下文时使用 evidenceId。只有本章明确要求完全缺失时可不写段落与引文，此时type必须为semantic.intent_omission，evidenceIds必须包含本定稿versionId与本章scene_beat的明确要求。',
    '事实、知情、连续性、提前泄露等冲突需要引用确实适用的权威事实或前文，不能以草稿、待确认推测或未来计划当成已经发生的事实。伏笔未来计划只能说明预期揭露顺序。',
    '区分可核实事实冲突与审美/创作建议，后者至多medium；仅在有明确冲突或重要要求遗漏依据时标为high。考虑作者明确确认的叙事例外，不机械消除有意留白。',
    'rationale说明问题、读者/剧情影响及判断依据，suggestion给出局部可执行的修订范围和应保留要素，不凭空写新事实；无法定位或缺少依据就不要报告，不修改正文或设定。只输出符合Schema的issues。',
  ].join('\n'),
);

function extractionPrompt(identity: PromptIdentity<'state_extract'>, system: string) {
  return definePrompt<StateExtractionPromptInput, StateExtractionOutput>(identity, {
    inputSchema: StateExtractionPromptInputSchema,
    outputSchema: StateExtractionOutputSchema,
    supportedModes: ['structured'],
    build(input): PromptBundle {
      const validated = StateExtractionPromptInputSchema.parse(input);
      return withPromptIdentity(identity, validated.constraintHash, {
        system,
        messages: [{ role: 'user', content: JSON.stringify(validated) }],
        structuredOutput: {
          name: 'state_extraction_v1',
          schema: StateExtractionOutputJsonSchema,
        },
      });
    },
  });
}

export const stateExtractPromptV1 = extractionPrompt(
  STATE_EXTRACT_PROMPT_V1_IDENTITY,
  '你是小说状态提取器。只从给定Final Version提出EntityState或计划中弧光里程碑的候选变化；每条必须引用正文逻辑块证据；不得输出previousValue、直接修改权威状态或提出Canon写入。',
);

export const stateExtractPrompt = extractionPrompt(
  STATE_EXTRACT_PROMPT_IDENTITY,
  '你是小说设定整理员。只从给定Final Version提出人物与世界状态、知情变化、时间线事件与依赖、人物关系变化、伏笔进度、计划中的人物成长节点、新人物与世界条目或已存在条目的固定事实建议。每条必须引用正文逻辑块证据，并使用Schema中对应的严格proposalType结构；不得输出previousValue，不得直接修改任何权威状态。',
);

export const ideaExplorePrompt = definePrompt<IdeaExplorePromptInput, IdeaExploreOutput>(
  IDEA_EXPLORE_PROMPT_IDENTITY,
  {
    inputSchema: IdeaExplorePromptInputSchema,
    outputSchema: IdeaExploreOutputSchema,
    supportedModes: ['structured'],
    build(input): PromptBundle {
      const validated = IdeaExplorePromptInputSchema.parse(input);
      return withPromptIdentity(IDEA_EXPLORE_PROMPT_IDENTITY, validated.constraintHash, {
        system:
          '你是中文长篇小说灵感编辑。根据作者指令、作品上下文、灵感类型、发散程度和展开深度提出可独立取舍的灵感；不得把建议写入权威设定或正文；只输出符合Schema的灵感卡候选。',
        messages: [
          {
            role: 'user',
            content: JSON.stringify({
              projectId: validated.projectId,
              scopeType: validated.scopeType,
              scopeId: validated.scopeId,
              chapterId: validated.chapterId,
              ideaKind: validated.ideaKind,
              divergenceLevel: validated.divergenceLevel,
              depthLevel: validated.depthLevel,
              authorInstruction: validated.authorInstruction,
              count: validated.count,
              context: validated.context,
            }),
          },
        ],
        structuredOutput: {
          name: 'idea_explore_v1',
          schema: IdeaExploreOutputJsonSchema,
        },
      });
    },
  },
);

export const journalSummaryPrompt = definePrompt<JournalAiPromptInput, JournalAiSummaryOutput>(
  JOURNAL_SUMMARY_PROMPT_IDENTITY,
  {
    inputSchema: JournalAiPromptInputSchema,
    outputSchema: JournalAiSummaryOutputSchema,
    supportedModes: ['structured'],
    build(input): PromptBundle {
      const validated = JournalAiPromptInputSchema.parse(input);
      return withPromptIdentity(JOURNAL_SUMMARY_PROMPT_IDENTITY, validated.constraintHash, {
        system:
          '你是中文长篇小说项目复盘编辑。只能依据确定性创作统计与已给出的项目摘要组织复盘；不得补造未发生事件、不得把推测写成事实、不得产生任何设定或正文写入。summary应简洁说明本周期实际进展，highlights只提来源可证实的变化，nextFocus只提出基于现有待处理信息的建议。',
        messages: [
          {
            role: 'user',
            content: JSON.stringify({
              journalEntryId: validated.journalEntryId,
              periodType: validated.periodType,
              deterministicSummary: validated.deterministicSummary,
              projectDigest: validated.projectDigest,
            }),
          },
        ],
        structuredOutput: {
          name: 'journal_summary_v1',
          schema: JournalAiSummaryOutputJsonSchema,
        },
      });
    },
  },
);

export const promptRegistry = [
  skeletonSpikePrompt,
  chapterSpikePrompt,
  skeletonPrompt,
  chapterPromptV1,
  chapterPrompt,
  rewritePromptV1,
  rewritePrompt,
  mergePrompt,
  validatePromptV1,
  validatePromptV2,
  validatePrompt,
  stateExtractPromptV1,
  stateExtractPrompt,
  ideaExplorePrompt,
  journalSummaryPrompt,
] as const;

type RegisteredPrompt = (typeof promptRegistry)[number];
const promptVersions = new Map<string, ReadonlyMap<number, RegisteredPrompt>>();

for (const definition of promptRegistry) {
  const existing = promptVersions.get(definition.promptId);
  const versions = new Map(existing ?? []);
  if (versions.has(definition.version)) {
    throw new Error(`Duplicate prompt registration: ${definition.promptId}@${definition.version}`);
  }
  versions.set(definition.version, definition);
  promptVersions.set(definition.promptId, versions);
}

export function getPromptDefinition(promptId: string, version: number): RegisteredPrompt {
  const versions = promptVersions.get(promptId);
  if (!versions) throw new RangeError(`Unknown prompt: ${promptId}@${version}`);
  const definition = versions.get(version);
  if (!definition) throw new RangeError(`Unknown prompt version: ${promptId}@${version}`);
  return definition;
}

export function listPromptVersions(promptId: string): readonly number[] {
  const versions = promptVersions.get(promptId);
  if (!versions) return [];
  return [...versions.keys()].sort((left, right) => left - right);
}
