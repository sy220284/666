import { authorConfirm } from '../../runtime/author-dialog.js';
import type { MemoryRecallSelection } from '@worldforge/contracts';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type {
  CandidateConflictItem,
  CandidateDocument,
  CandidatePreview,
  CandidateSummary,
  CandidateUndoPreview,
  Chapter,
  DraftDocument,
  GenerationIntent,
  GenerationRun,
  ProjectWorkspaceSummary,
  RewriteSelectionAnchor,
  SkeletonCandidateOutput,
  VersionDocument,
} from '@worldforge/contracts';

import type { RendererBridgeAdapter } from '../../bridge/renderer-bridge-adapter.js';
import { rendererCommandCoordinatorFor } from '../../runtime/command-coordinator.js';
import type { AppDisclosureMode } from '../../shell/app-shell-model.js';
import { refreshCandidateGenerationRun } from './candidate-generation-refresh.js';
import { CandidateReviewDisplay } from './candidate-review-display.js';
import { CandidateSemanticReviewPanel } from './candidate-semantic-review.js';
import { SkeletonBranchComparison } from './skeleton-branch-comparison.js';
import {
  buildCandidateSelection,
  candidateReviewCollections,
  toggleSelectionSet,
  type CandidateSelectionMode,
} from './candidate-selection.js';
import {
  applyCandidate,
  cancelCandidatePreview,
  discardCandidate,
  saveSkeletonCandidate,
  undoCandidate,
  type CandidateActionContext,
} from './candidate-preview-actions.js';
import {
  loadCandidateDocument,
  loadCandidateList,
  loadCandidateUndo,
  type CandidateReviewLoader,
} from './candidate-review-loader.js';
import {
  GenerationStudio,
  type ChapterGenerationSource,
  type GenerationMode,
} from './generation-studio.js';
import { buildChapterIntent, startGenerationTask } from './generation-start.js';
import { ChapterWorkflowPanel } from './chapter-workflow-panel.js';
import { useGenerationTaskSubscription } from './generation-task-subscription.js';
import { useGenerationSources } from './use-generation-sources.js';
import { useGenerationRunActions } from './use-generation-run-actions.js';

export function CandidateReviewPanel({
  bridge,
  chapter,
  disclosureMode = 'professional',
  draft,
  project,
  flush,
  onDraftReplace,
  onClose,
  getRewriteSelectionAnchor,
  initialGenerationMode,
  initialGenerationInstruction,
  initialCandidateId,
  initialReviewRunId,
}: {
  readonly bridge: RendererBridgeAdapter;
  readonly chapter: Chapter;
  readonly disclosureMode?: AppDisclosureMode;
  readonly draft: DraftDocument;
  readonly project: ProjectWorkspaceSummary;
  readonly flush: () => Promise<boolean>;
  readonly onDraftReplace: (draft: DraftDocument, message: string) => void;
  readonly onClose: () => void;
  readonly getRewriteSelectionAnchor: () => Promise<RewriteSelectionAnchor | null>;
  readonly initialGenerationMode?: string | null;
  readonly initialGenerationInstruction?: string;
  readonly initialCandidateId?: string | null;
  readonly initialReviewRunId?: string | null;
}) {
  const readOnly = project.databaseMode !== 'read-write';
  const [candidates, setCandidates] = useState<readonly CandidateSummary[]>([]);
  const [candidateId, setCandidateIdState] = useState('');
  const selectedCandidateId = useRef('');
  const setCandidateId = useCallback((id: string) => {
    selectedCandidateId.current = id;
    setCandidateIdState(id);
  }, []);
  const [preview, setPreview] = useState<CandidatePreview | null>(null);
  const [undoPreview, setUndoPreview] = useState<CandidateUndoPreview | null>(null);
  const [selectionMode, setSelectionMode] = useState<CandidateSelectionMode>('all');
  const [selectedBlocks, setSelectedBlocks] = useState<Set<string>>(new Set());
  const [selectedBeats, setSelectedBeats] = useState<Set<string>>(new Set());
  const [conflicts, setConflicts] = useState<readonly CandidateConflictItem[]>([]);
  const [status, setStatus] = useState(
    disclosureMode === 'beginner'
      ? '预览只读取已保存的当前稿，不会写入作品数据库。'
      : `预览只读取已保存的当前稿（保存序号 ${draft.revision}），不会写入作品数据库。`,
  );
  const [pending, setPending] = useState(false);
  const [workflowBusy, setWorkflowBusy] = useState(false);
  const documentRequest = useRef(0);
  const generationEpoch = useRef(0);
  const previewRequest = useRef<string | null>(null);
  const [selectedDocument, setSelectedDocument] = useState<CandidateDocument | null>(null);
  const [baseVersion, setBaseVersion] = useState<VersionDocument | null>(null);
  const {
    providers,
    providerId,
    setProviderId,
    sceneBeats,
    mergeMappingMode,
    setMergeMappingMode,
  } = useGenerationSources(bridge, project.projectId, chapter.id);
  const [generationMode, setGenerationMode] = useState<GenerationMode>('chapter');
  useEffect(() => {
    if (
      initialGenerationMode === 'skeleton' ||
      initialGenerationMode === 'chapter' ||
      initialGenerationMode === 'rewrite' ||
      initialGenerationMode === 'merge'
    ) {
      setGenerationMode(initialGenerationMode);
    }
  }, [initialGenerationMode]);
  const [chapterSource, setChapterSource] =
    useState<ChapterGenerationSource>('direct_chapter_goal');
  const [chapterGoal, setChapterGoal] = useState('');
  const [tendency, setTendency] = useState('');
  const [generationInstruction, setGenerationInstruction] = useState(
    initialGenerationInstruction ?? '',
  );
  const [memoryRecallSelection, setMemoryRecallSelection] = useState<MemoryRecallSelection>();
  const [targetCharacters, setTargetCharacters] = useState(3_000);
  const [candidateCount, setCandidateCount] = useState(3);
  const [selectedSkeletonId, setSelectedSkeletonId] = useState('');
  useEffect(
    () => setMemoryRecallSelection(undefined),
    [
      chapter.id,
      chapterGoal,
      chapterSource,
      generationInstruction,
      selectedSkeletonId,
      targetCharacters,
    ],
  );
  const [acknowledgeStaleSkeleton, setAcknowledgeStaleSkeleton] = useState(false);
  const [mergeCandidateIds, setMergeCandidateIds] = useState<Set<string>>(new Set());
  const [mergeBeatSources, setMergeBeatSources] = useState<Record<string, string>>({});
  const [activeRun, setActiveRun] = useState<GenerationRun | null>(null);
  const [semanticOperation, setSemanticOperation] = useState<{
    readonly runId: string;
    readonly candidateId: string;
    readonly kind: 'validate' | 'rewrite';
  } | null>(null);
  const [semanticPreparing, setSemanticPreparing] = useState(false);
  const [repairPair, setRepairPair] = useState<{
    readonly sourceId: string;
    readonly resultId: string;
  } | null>(null);
  const [selectedRun, setSelectedRun] = useState<GenerationRun | null>(null);
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  const [generationStatus, setGenerationStatus] =
    useState('可按任务自动选择智能连接，也可手动指定。');
  const [skeletonEndingHook, setSkeletonEndingHook] = useState('');
  const [skeletonTendency, setSkeletonTendency] = useState('');
  const [lastGenerationIntent, setLastGenerationIntent] = useState<GenerationIntent | null>(null);
  const commandPrefix = useMemo(
    () => `writing:${project.projectId}:${chapter.id}:`,
    [chapter.id, project.projectId],
  );
  const commandCoordinator = useMemo(() => rendererCommandCoordinatorFor(setPending), [setPending]);

  const loader = useMemo<CandidateReviewLoader>(
    () => ({
      bridge,
      disclosureMode,
      projectId: project.projectId,
      chapterId: chapter.id,
      commandPrefix,
      documentRequest,
      previewRequest,
      setCandidates,
      setPreview,
      setUndoPreview,
      setSelectedDocument,
      setSelectedRun,
      setSelectionMode,
      setSelectedBlocks,
      setSelectedBeats,
      setSelectedSkeletonId,
      setSkeletonEndingHook,
      setSkeletonTendency,
      setConflicts,
      setStatus,
      setPending,
    }),
    [bridge, chapter.id, commandPrefix, disclosureMode, project.projectId],
  );
  const refreshList = useCallback(
    (canCommit?: () => boolean) => loadCandidateList(loader, canCommit),
    [loader],
  );
  const loadUndo = useCallback(
    (nextPreview: CandidatePreview, canCommit?: () => boolean) =>
      loadCandidateUndo(loader, nextPreview, canCommit),
    [loader],
  );
  const loadCandidate = useCallback(
    (nextCandidateId: string) => loadCandidateDocument(loader, nextCandidateId),
    [loader],
  );

  useEffect(() => {
    let active = true;
    const sourceVersionId = selectedDocument?.sourceVersionId ?? null;
    if (!sourceVersionId || selectedDocument?.candidateType === 'skeleton') {
      setBaseVersion(null);
      return () => {
        active = false;
      };
    }
    setBaseVersion(null);
    void bridge.version
      .get(
        { projectId: project.projectId, chapterId: chapter.id, versionId: sourceVersionId },
        { mode: 'replace' },
      )
      .then((outcome) => {
        if (!active) return;
        setBaseVersion(outcome.state === 'success' ? outcome.data : null);
      });
    return () => {
      active = false;
    };
  }, [bridge, chapter.id, project.projectId, selectedDocument]);

  useEffect(() => {
    let active = true;
    setCandidates([]);
    setCandidateId('');
    setPreview(null);
    setUndoPreview(null);
    setSelectedDocument(null);
    setBaseVersion(null);
    setSelectedRun(null);
    setSelectedBlocks(new Set());
    setSelectedBeats(new Set());
    setConflicts([]);
    setSelectedSkeletonId('');
    setSkeletonEndingHook('');
    setSkeletonTendency('');
    setAcknowledgeStaleSkeleton(false);
    setActiveRun(null);
    setSemanticOperation(null);
    setSemanticPreparing(false);
    setRepairPair(null);
    setActiveTaskId(null);
    setLastGenerationIntent(null);
    setStatus('正在读取当前章节建议稿…');
    setGenerationStatus('可按任务自动选择智能连接，也可手动指定。');
    void refreshList(() => active).then((items) => {
      if (!active) return;
      const first = initialCandidateId
        ? items.find((item) => item.candidateId === initialCandidateId)
        : initialReviewRunId
          ? undefined
          : items[0];
      if (!first) {
        setStatus(
          initialCandidateId || initialReviewRunId
            ? '该任务结果已不存在或无法读取。'
            : '当前章节没有建议稿。',
        );
        return;
      }
      setCandidateId(first.candidateId);
      void loadCandidate(first.candidateId);
    });
    return () => {
      active = false;
      commandCoordinator.invalidatePrefix(commandPrefix);
      generationEpoch.current += 1;
      documentRequest.current += 1;
      const requestId = previewRequest.current;
      previewRequest.current = null;
      if (requestId) void bridge.candidateAction.cancelPreview(requestId);
    };
  }, [
    bridge,
    commandCoordinator,
    commandPrefix,
    loadCandidate,
    refreshList,
    setCandidateId,
    initialCandidateId,
    initialReviewRunId,
  ]);

  const refreshActiveRun = useCallback(
    () =>
      refreshCandidateGenerationRun({
        activeRun,
        bridge,
        disclosureMode,
        projectId: project.projectId,
        loader,
        generationEpoch,
        loadCandidate,
        setActiveRun: (run) => {
          setActiveRun(run);
          if (
            run.status === 'succeeded' &&
            semanticOperation?.kind === 'rewrite' &&
            semanticOperation.runId === run.runId
          ) {
            const result = run.resultRefs.find((entry) => entry.resultType === 'candidate');
            if (result)
              setRepairPair({ sourceId: semanticOperation.candidateId, resultId: result.resultId });
          }
        },
        setGenerationStatus,
        setCandidateId,
        setActiveTaskId,
        semanticReviewSource: semanticOperation?.kind === 'validate' ? semanticOperation : null,
        isSelectedCandidate: (id) => selectedCandidateId.current === id,
      }),
    [
      activeRun,
      bridge,
      disclosureMode,
      loadCandidate,
      loader,
      project.projectId,
      semanticOperation,
      setCandidateId,
    ],
  );

  useGenerationTaskSubscription({
    activeTaskId,
    bridge,
    projectId: project.projectId,
    onStatus: setGenerationStatus,
    onTerminal: refreshActiveRun,
  });

  const selection = useMemo(
    () => buildCandidateSelection(preview, selectionMode, selectedBlocks, selectedBeats),
    [preview, selectedBeats, selectedBlocks, selectionMode],
  );

  const cancel = async (): Promise<void> => {
    const epoch = generationEpoch.current;
    if (
      (await cancelCandidatePreview(bridge, previewRequest.current)) &&
      generationEpoch.current === epoch
    )
      setStatus('正在取消差异计算…');
  };

  const actionContext = useMemo<CandidateActionContext>(
    () => ({
      bridge,
      disclosureMode,
      projectId: project.projectId,
      chapterId: chapter.id,
      commandPrefix,
      readOnly,
      refreshList,
      onDraftReplace,
      setPreview,
      setUndoPreview,
      setSelectedDocument,
      setSkeletonEndingHook,
      setSkeletonTendency,
      setConflicts,
      setStatus,
      setPending,
    }),
    [
      bridge,
      chapter.id,
      commandPrefix,
      disclosureMode,
      onDraftReplace,
      project.projectId,
      readOnly,
      refreshList,
    ],
  );
  const discard = () => discardCandidate(actionContext, selectedDocument);
  const apply = () => applyCandidate({ ...actionContext, flush, loadUndo }, preview, selection);
  const undo = () => undoCandidate(actionContext, undoPreview);

  const { skeletonCandidates, proseCandidates, reviewGroups } = useMemo(
    () => candidateReviewCollections(candidates),
    [candidates],
  );

  const startGeneration = async (
    continuationOfRunId: string | null = null,
    intentOverride: GenerationIntent | null = null,
    rewriteChapter = false,
  ): Promise<void> => {
    if (workflowBusy) return;
    generationEpoch.current += 1;
    documentRequest.current += 1;
    setActiveTaskId(null);
    return startGenerationTask({
      bridge,
      projectId: project.projectId,
      chapterId: chapter.id,
      commandPrefix,
      draft,
      providerId,
      providers,
      readOnly,
      flush,
      generationMode,
      chapterSource,
      chapterGoal,
      tendency,
      generationInstruction,
      memoryRecallSelection,
      targetCharacters,
      candidateCount,
      sceneBeats,
      selectedSkeletonId,
      skeletonCandidates,
      acknowledgeStaleSkeleton,
      mergeMappingMode,
      mergeCandidateIds,
      mergeBeatSources,
      getRewriteSelectionAnchor,
      rewriteChapter,
      confirmRewrite: (paragraphs, characters) =>
        authorConfirm({
          title: rewriteChapter ? '确认改写整章' : '确认改写选区',
          message: `本次改写 ${paragraphs} 段，共 ${characters} 个字符。结果先存为建议稿，原文保持不变。`,
          confirmLabel: '开始改写',
        }),
      continuationOfRunId,
      intentOverride,
      setPending,
      setStatus: setGenerationStatus,
      setLastIntent: setLastGenerationIntent,
      onStarted: (run, taskId) => {
        setActiveRun(run);
        setActiveTaskId(taskId);
        if (intentOverride?.runType === 'validate' && intentOverride.sourceCandidateId) {
          setSemanticOperation({
            runId: run.runId,
            candidateId: intentOverride.sourceCandidateId,
            kind: 'validate',
          });
        } else if (
          intentOverride?.runType === 'rewrite' &&
          intentOverride.scope.scopeType === 'candidate_selection'
        ) {
          setSemanticOperation({
            runId: run.runId,
            candidateId: intentOverride.scope.anchor.candidateId,
            kind: 'rewrite',
          });
        } else {
          setSemanticOperation(null);
        }
      },
    });
  };

  const { cancelGeneration, decidePartial } = useGenerationRunActions({
    activeRun,
    bridge,
    projectId: project.projectId,
    commandPrefix,
    setPending,
    refreshCandidates: refreshList,
    setActiveRun,
    setStatus: setGenerationStatus,
  });

  const saveSkeletonEdit = (payload: SkeletonCandidateOutput) =>
    saveSkeletonCandidate(
      actionContext,
      selectedDocument,
      payload.tendency,
      payload.endingHook,
      payload,
    );

  const generationRunning = activeRun?.status === 'running' || activeRun?.status === 'queued';
  const reviewCandidate =
    selectedDocument?.candidateType !== 'skeleton' && selectedDocument?.candidateId === candidateId
      ? selectedDocument
      : null;
  const reviewOperation =
    semanticOperation?.runId === activeRun?.runId &&
    semanticOperation?.candidateId === reviewCandidate?.candidateId
      ? semanticOperation
      : null;
  const relatedCandidateId =
    reviewCandidate && repairPair
      ? repairPair.resultId === reviewCandidate.candidateId
        ? repairPair.sourceId
        : repairPair.sourceId === reviewCandidate.candidateId
          ? repairPair.resultId
          : null
      : null;
  const relatedCandidate = relatedCandidateId
    ? candidates.find((item) => item.candidateId === relatedCandidateId)
    : undefined;
  const semanticReviewUnavailable = Boolean(
    initialReviewRunId &&
    initialCandidateId === reviewCandidate?.candidateId &&
    reviewCandidate?.semanticReview?.runId !== initialReviewRunId,
  );
  const semanticReviewPanel = semanticReviewUnavailable ? (
    <p role="status">该次审阅结果已被替换或不可用。</p>
  ) : reviewCandidate ? (
    <CandidateSemanticReviewPanel
      key={`${reviewCandidate.candidateId}:${reviewCandidate.contentHash}:${reviewCandidate.semanticReview?.runId ?? 'none'}`}
      candidate={reviewCandidate}
      currentDraft={
        preview?.candidate.candidateId === reviewCandidate.candidateId ? preview.draft : draft
      }
      bridge={bridge}
      providers={providers}
      providerId={providerId}
      onProviderChange={setProviderId}
      readOnly={readOnly}
      busy={pending || generationRunning || workflowBusy}
      cancelPending={pending}
      running={generationRunning && reviewOperation ? reviewOperation.kind : null}
      tracked={Boolean(reviewOperation)}
      generationStatus={generationStatus}
      onPreparingChange={setSemanticPreparing}
      relatedCandidate={
        relatedCandidate
          ? {
              title: relatedCandidate.title,
              label:
                relatedCandidate.candidateId === repairPair?.sourceId
                  ? '查看返修前的原建议稿'
                  : '查看返修后的新建议稿',
              open: () => {
                setCandidateId(relatedCandidate.candidateId);
                void loadCandidate(relatedCandidate.candidateId);
              },
            }
          : null
      }
      onStart={(intent) => startGeneration(null, intent)}
      onCancel={cancelGeneration}
      onRefresh={() => loadCandidate(reviewCandidate.candidateId)}
    />
  ) : null;

  return (
    <section className="candidate-workbench" data-candidate-preview-dialog>
      <header className="feature-card__heading">
        <div>
          <h2>智能创作与建议稿工作台</h2>
          <p>先确定创作方向，再审阅建议稿。只有你选择采用的内容才会进入当前稿。</p>
        </div>
      </header>
      <GenerationStudio
        chapterWorkflow={
          <ChapterWorkflowPanel
            key={`${project.projectId}:${chapter.id}`}
            bridge={bridge}
            projectId={project.projectId}
            chapterId={chapter.id}
            intent={buildChapterIntent({
              chapterSource,
              chapterGoal,
              selectedSkeletonId,
              skeletonCandidates,
              acknowledgeStaleSkeleton,
              sceneBeats,
              targetCharacters,
              generationInstruction,
              memoryRecallSelection,
            })}
            providers={providers}
            currentProviderId={providerId}
            disabled={
              readOnly || (!workflowBusy && (pending || semanticPreparing || generationRunning))
            }
            flush={flush}
            onBusy={(value) => {
              setWorkflowBusy(value);
              if (value) {
                generationEpoch.current += 1;
                setActiveTaskId(null);
                setSemanticOperation(null);
              }
            }}
            onCandidate={(id) => {
              setCandidateId(id);
              void refreshList().then(() => loadCandidate(id));
            }}
            onRun={setActiveRun}
            onRefresh={refreshList}
          />
        }
        memoryRecallSelection={memoryRecallSelection}
        onMemoryRecallSelectionChange={setMemoryRecallSelection}
        previewScope={{
          bridge,
          projectId: project.projectId,
          chapterId: chapter.id,
          revision: draft.revision,
        }}
        activeRun={activeRun}
        disclosureMode={disclosureMode}
        acknowledgeStaleSkeleton={acknowledgeStaleSkeleton}
        candidateCount={candidateCount}
        chapterGoal={chapterGoal}
        chapterSource={chapterSource}
        generationInstruction={generationInstruction}
        generationMode={generationMode}
        generationStatus={generationStatus}
        lastGenerationIntent={lastGenerationIntent}
        mergeBeatSources={mergeBeatSources}
        mergeCandidateIds={mergeCandidateIds}
        mergeMappingMode={mergeMappingMode}
        pending={pending || semanticPreparing || workflowBusy}
        proseCandidates={proseCandidates}
        providerId={providerId}
        providers={providers}
        readOnly={readOnly}
        sceneBeats={sceneBeats}
        selectedSkeletonId={selectedSkeletonId}
        skeletonCandidates={skeletonCandidates}
        targetCharacters={targetCharacters}
        tendency={tendency}
        onAcknowledgeStaleSkeletonChange={setAcknowledgeStaleSkeleton}
        onCancelGeneration={() => void cancelGeneration()}
        onCandidateCountChange={setCandidateCount}
        onChapterGoalChange={setChapterGoal}
        onChapterSourceChange={setChapterSource}
        onDecidePartial={(decision) => void decidePartial(decision)}
        onGenerationInstructionChange={setGenerationInstruction}
        onGenerationModeChange={setGenerationMode}
        onMergeBeatSourceChange={(beatId, source) =>
          setMergeBeatSources((current) => ({ ...current, [beatId]: source }))
        }
        onMergeCandidateChange={(nextCandidateId, included) =>
          setMergeCandidateIds(toggleSelectionSet(mergeCandidateIds, nextCandidateId, included))
        }
        onMergeMappingModeChange={setMergeMappingMode}
        onProviderIdChange={setProviderId}
        onRetryRewrite={() =>
          lastGenerationIntent && void startGeneration(null, lastGenerationIntent)
        }
        onSelectedSkeletonChange={(nextCandidateId) => {
          setSelectedSkeletonId(nextCandidateId);
          setAcknowledgeStaleSkeleton(false);
        }}
        onRewriteChapter={() => void startGeneration(null, null, true)}
        onStartGeneration={() => void startGeneration()}
        onTargetCharactersChange={setTargetCharacters}
        onTendencyChange={setTendency}
      />
      <SkeletonBranchComparison
        bridge={bridge}
        projectId={project.projectId}
        chapterId={chapter.id}
        candidates={skeletonCandidates}
        selected={selectedDocument}
        onChoose={(id) => {
          setCandidateId(id);
          void loadCandidate(id);
        }}
      />
      <CandidateReviewDisplay
        currentBlocks={draft.blocks}
        apply={apply}
        disclosureMode={disclosureMode}
        baseVersion={baseVersion}
        cancel={cancel}
        candidateId={candidateId}
        conflicts={conflicts}
        discard={discard}
        loadCandidate={loadCandidate}
        onClose={onClose}
        pending={pending || semanticPreparing || generationRunning || workflowBusy}
        preview={preview}
        previewRequest={previewRequest}
        providers={providers}
        readOnly={readOnly}
        reviewGroups={reviewGroups}
        saveSkeletonEdit={saveSkeletonEdit}
        onSkeletonEditError={setStatus}
        sceneBeats={sceneBeats}
        selectedBeats={selectedBeats}
        selectedBlocks={selectedBlocks}
        selectedDocument={selectedDocument}
        semanticReviewPanel={semanticReviewPanel}
        selectedRun={selectedRun}
        selection={selection}
        selectionMode={selectionMode}
        skeletonEndingHook={skeletonEndingHook}
        skeletonTendency={skeletonTendency}
        startGeneration={startGeneration}
        status={status}
        undo={undo}
        undoPreview={undoPreview}
        setAcknowledgeStaleSkeleton={setAcknowledgeStaleSkeleton}
        setCandidateId={setCandidateId}
        setChapterSource={setChapterSource}
        setGenerationMode={setGenerationMode}
        setSelectedBeats={setSelectedBeats}
        setSelectedBlocks={setSelectedBlocks}
        setSelectedSkeletonId={setSelectedSkeletonId}
        setSelectionMode={setSelectionMode}
        setSkeletonEndingHook={setSkeletonEndingHook}
        setSkeletonTendency={setSkeletonTendency}
      />
    </section>
  );
}
