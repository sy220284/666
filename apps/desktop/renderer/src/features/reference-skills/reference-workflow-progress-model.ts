import type { WorkflowStageId } from '@worldforge/contracts';

import type { AuthorNavigationTarget } from '../../shell/navigation-target.js';

interface ChapterFact {
  readonly id: string;
  readonly title: string;
  readonly activeDraftId: string | null;
}
interface BriefFact {
  readonly concept: string;
  readonly readingPromise: string;
  readonly protagonistGoal: string;
  readonly coreConflict: string;
  readonly endingIntent: string;
}
interface CandidateFact {
  readonly candidateId: string;
  readonly projectId: string;
  readonly chapterId: string;
  readonly candidateType: string;
  readonly title: string;
  readonly status: string;
  readonly completeness: string;
}
interface VersionFact {
  readonly versionId: string;
  readonly projectId: string;
  readonly chapterId: string;
  readonly title: string;
  readonly createdAt: string;
}
interface ValidationFact {
  readonly batches: readonly {
    readonly batchId: string;
    readonly projectId: string;
    readonly chapterId: string;
    readonly sourceVersionId: string;
    readonly anchorFreshness: string;
    readonly semanticFreshness: string;
    readonly createdAt: string;
  }[];
  readonly issues: readonly {
    readonly issueId: string;
    readonly batchId: string;
    readonly projectId: string;
    readonly status: string;
    readonly anchor: { readonly chapterId: string | null; readonly versionId: string | null };
  }[];
}

export interface WorkflowProgressFacts {
  readonly projectId: string;
  readonly chapter: ChapterFact | null;
  readonly chapters?: readonly ChapterFact[];
  readonly chapterMissing?: boolean;
  readonly structureUnavailable?: boolean;
  readonly brief: BriefFact | null;
  readonly plotNodes: readonly { readonly id: string; readonly title: string }[] | null;
  readonly candidates: readonly CandidateFact[] | null;
  readonly versions: readonly VersionFact[] | null;
  readonly finalVersionId: string | null;
  readonly validation: ValidationFact | null;
}

// A read-only projection of the existing renderer bridge. There is deliberately no
// draft.open, generation or adoption operation: opening this page must not create data.
interface ReadResult<T> {
  readonly state: string;
  readonly data?: T;
}
export interface WorkflowProgressReader {
  readonly planning: {
    readonly listStructure: (projectId: string) => Promise<
      ReadResult<{
        readonly projectId: string;
        readonly volumes: readonly { readonly chapters: readonly ChapterFact[] }[];
      }>
    >;
    readonly getBrief: (projectId: string) => Promise<ReadResult<BriefFact>>;
    readonly listPlotNodes: (projectId: string) => Promise<
      ReadResult<{
        readonly nodes: readonly { readonly id: string; readonly title: string }[];
      }>
    >;
  };
  readonly candidate: {
    readonly list: (
      projectId: string,
      chapterId: string,
    ) => Promise<ReadResult<{ readonly candidates: readonly CandidateFact[] }>>;
  };
  readonly version: {
    readonly list: (
      projectId: string,
      chapterId: string,
    ) => Promise<
      ReadResult<{
        readonly versions: readonly VersionFact[];
        readonly finalVersionId: string | null;
      }>
    >;
  };
  readonly validation: {
    readonly list: (input: {
      readonly projectId: string;
      readonly chapterId: string;
      readonly includeClosed: boolean;
    }) => Promise<ReadResult<ValidationFact>>;
  };
}

async function read<T>(request: () => Promise<ReadResult<T>>): Promise<T | null> {
  try {
    const result = await request();
    return result.state === 'success' ? (result.data ?? null) : null;
  } catch {
    return null;
  }
}

export async function loadWorkflowProgress(
  bridge: WorkflowProgressReader,
  projectId: string,
  selectedChapterId: string | null,
): Promise<WorkflowProgressFacts> {
  const [structure, brief, plot] = await Promise.all([
    read(() => bridge.planning.listStructure(projectId)),
    read(() => bridge.planning.getBrief(projectId)),
    read(() => bridge.planning.listPlotNodes(projectId)),
  ]);
  const structureValid = structure?.projectId === projectId;
  const chapters = structureValid ? structure.volumes.flatMap((volume) => volume.chapters) : [];
  const chapter = selectedChapterId
    ? (chapters.find((item) => item.id === selectedChapterId) ?? null)
    : (chapters[0] ?? null);
  const [candidates, versions, validation] = chapter
    ? await Promise.all([
        read(() => bridge.candidate.list(projectId, chapter.id)),
        read(() => bridge.version.list(projectId, chapter.id)),
        read(() =>
          bridge.validation.list({ projectId, chapterId: chapter.id, includeClosed: true }),
        ),
      ])
    : [null, null, null];
  return {
    projectId,
    chapter,
    chapters,
    structureUnavailable: !structureValid,
    chapterMissing: structureValid && Boolean(selectedChapterId) && !chapter,
    brief,
    plotNodes: plot?.nodes ?? null,
    candidates: candidates?.candidates ?? null,
    versions: versions?.versions ?? null,
    finalVersionId: versions?.finalVersionId ?? null,
    validation,
  };
}

export interface WorkflowProgressAction {
  readonly stageId: WorkflowStageId;
  readonly label: string;
  readonly target?: AuthorNavigationTarget;
  readonly review?: { readonly chapterId: string; readonly versionId: string };
}
export interface WorkflowStageProgress {
  readonly id: WorkflowStageId;
  readonly state: 'recorded' | 'pending' | 'unknown';
  readonly detail: string;
  readonly artifact?: WorkflowProgressAction;
}
export interface WorkflowProgress {
  readonly stages: readonly WorkflowStageProgress[];
  readonly next: WorkflowProgressAction | null;
}

export function buildWorkflowProgress(
  facts: WorkflowProgressFacts,
  selected: readonly WorkflowStageId[],
): WorkflowProgress {
  const { projectId, chapter } = facts;
  const belongs = (item: { readonly projectId: string; readonly chapterId: string }): boolean =>
    item.projectId === projectId && item.chapterId === chapter?.id;
  const candidates = facts.candidates?.filter((item) => belongs(item) && item.status === 'pending');
  const versions = facts.versions
    ?.filter(belongs)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const latest = versions?.[0];
  const finalVersion = versions?.find((version) => version.versionId === facts.finalVersionId);
  const missingFinal = Boolean(facts.finalVersionId) && !finalVersion;
  const batches = facts.validation?.batches.filter(
    (batch) =>
      belongs(batch) &&
      batch.sourceVersionId === finalVersion?.versionId &&
      batch.anchorFreshness === 'current' &&
      batch.semanticFreshness === 'current',
  );
  const batchIds = new Set(batches?.map((batch) => batch.batchId));
  const issues = facts.validation?.issues.filter(
    (issue) =>
      issue.projectId === projectId &&
      issue.anchor.chapterId === chapter?.id &&
      issue.anchor.versionId === finalVersion?.versionId &&
      batchIds.has(issue.batchId) &&
      issue.status === 'open',
  );
  const draftTarget: AuthorNavigationTarget | undefined = chapter
    ? {
        type: 'draft-block',
        projectId,
        chapterId: chapter.id,
        logicalBlockId: null,
        query: null,
      }
    : undefined;
  const candidate = candidates?.[0];
  const candidateAction: WorkflowProgressAction | undefined = candidate
    ? {
        stageId: 'writing',
        label: '审阅建议稿',
        target: {
          type: 'task-result',
          projectId,
          chapterId: candidate.chapterId,
          result: {
            resultType: 'candidate',
            resultId: candidate.candidateId,
            candidateKind: candidate.candidateType === 'skeleton' ? 'skeleton' : 'prose',
          },
          generationMode: null,
        },
      }
    : undefined;
  const versionAction: WorkflowProgressAction | undefined = latest
    ? {
        stageId: 'delivery',
        label: latest.title,
        target: {
          type: 'version',
          projectId,
          chapterId: latest.chapterId,
          versionId: latest.versionId,
          query: null,
        },
      }
    : undefined;
  const briefPresent =
    facts.brief &&
    [
      facts.brief.concept,
      facts.brief.readingPromise,
      facts.brief.protagonistGoal,
      facts.brief.coreConflict,
      facts.brief.endingIntent,
    ].some((value) => value.trim());
  const all: readonly WorkflowStageProgress[] = [
    {
      id: 'inspiration',
      state: facts.brief === null ? 'unknown' : briefPresent ? 'recorded' : 'pending',
      detail:
        facts.brief === null ? '构思暂未读到' : briefPresent ? '已有作品构思' : '还没有作品构思',
      artifact: { stageId: 'inspiration', label: '打开作品构思' },
    },
    {
      id: 'planning',
      state: facts.plotNodes === null ? 'unknown' : facts.plotNodes.length ? 'recorded' : 'pending',
      detail:
        facts.plotNodes === null ? '大纲暂未读到' : `已有 ${facts.plotNodes.length} 个情节节点`,
      ...(facts.plotNodes?.[0]
        ? {
            artifact: {
              stageId: 'planning' as const,
              label: facts.plotNodes[0].title,
              target: { type: 'plot-node' as const, projectId, plotNodeId: facts.plotNodes[0].id },
            },
          }
        : { artifact: { stageId: 'planning' as const, label: '安排故事大纲' } }),
    },
    {
      id: 'writing',
      state:
        !chapter || candidates === undefined
          ? 'unknown'
          : chapter.activeDraftId || candidate
            ? 'recorded'
            : 'pending',
      detail: !chapter
        ? '尚未选择章节'
        : candidates === undefined
          ? '建议稿暂未读到'
          : candidate
            ? `${candidates.length} 份待审建议稿${candidates.some((item) => item.completeness === 'partial') ? '（含未完成稿）' : ''}`
            : chapter.activeDraftId
              ? '已有当前稿，内容可继续编辑'
              : '还没有当前稿',
      ...(candidateAction
        ? { artifact: { ...candidateAction, label: candidate?.title || candidateAction.label } }
        : draftTarget
          ? {
              artifact: { stageId: 'writing' as const, label: '打开当前稿', target: draftTarget },
            }
          : {}),
    },
    {
      id: 'review',
      state:
        !chapter || facts.validation === null || versions === undefined || missingFinal
          ? 'unknown'
          : batches?.length && !issues?.length
            ? 'recorded'
            : 'pending',
      detail: !chapter
        ? '尚未选择章节'
        : facts.validation === null || versions === undefined || missingFinal
          ? '检查记录暂未读到'
          : !finalVersion
            ? '当前稿待确认定稿'
            : !batches?.length
              ? '当前定稿待检查'
              : issues?.length
                ? `${issues.length} 个问题待处理`
                : '当前定稿已检查',
      ...(finalVersion && chapter
        ? {
            artifact: {
              stageId: 'review' as const,
              label: '打开内容检查',
              review: { chapterId: chapter.id, versionId: finalVersion.versionId },
            },
          }
        : {}),
    },
    {
      id: 'delivery',
      state:
        !chapter || versions === undefined ? 'unknown' : versions.length ? 'recorded' : 'pending',
      detail: !chapter
        ? '尚未选择章节'
        : versions === undefined
          ? '版本暂未读到'
          : `${versions.length} 个可选版本`,
      ...(versionAction ? { artifact: versionAction } : {}),
    },
  ];
  const stages = all.filter((stage) => selected.includes(stage.id));
  // Unknown prerequisites fail closed; navigating is always an author action.
  if (!chapter || stages.some((stage) => stage.state === 'unknown')) return { stages, next: null };
  if (candidateAction && selected.includes('writing')) return { stages, next: candidateAction };
  const setup = stages.find(
    (stage) => (stage.id === 'inspiration' || stage.id === 'planning') && stage.state === 'pending',
  );
  if (setup)
    return {
      stages,
      next: {
        stageId: setup.id,
        label: setup.id === 'inspiration' ? '完善作品构思' : '安排故事大纲',
      },
    };
  if (!finalVersion)
    return {
      stages,
      next: {
        stageId: 'review',
        label: chapter.activeDraftId ? '确认并定稿' : '开始写作',
        ...(draftTarget ? { target: draftTarget } : {}),
      },
    };
  if (selected.includes('review') && (!batches?.length || issues?.length))
    return {
      stages,
      next: {
        stageId: 'review',
        label: issues?.length ? '处理检查问题' : '检查当前定稿',
        review: { chapterId: chapter.id, versionId: finalVersion.versionId },
      },
    };
  return {
    stages,
    next: selected.includes('delivery') ? { stageId: 'delivery', label: '选择版本导出' } : null,
  };
}
