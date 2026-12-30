import type { MutableRefObject, ReactNode } from 'react';

import type {
  DraftDocument,
  CandidateConflictItem,
  CandidateDocument,
  CandidatePreview,
  CandidateSelection,
  CandidateUndoPreview,
  GenerationRun,
  ProviderSummary,
  SceneBeat,
  SkeletonCandidateOutput,
  VersionDocument,
} from '@worldforge/contracts';

import type { AppDisclosureMode } from '../../shell/app-shell-model.js';
import { candidateConflictLabel } from './candidate-conflicts.js';
import { CandidateSkeletonReview } from './candidate-skeleton-review.js';
import { toggleSelectionSet, type CandidateSelectionMode } from './candidate-selection.js';
import type { ChapterGenerationSource, GenerationMode } from './generation-studio.js';
import { ReviewDiffPanel } from './review-diff-panel.js';
import {
  candidateCompletenessLabel,
  candidateStatusLabel,
  candidateTypeLabel,
  sceneBeatReviewLabel,
  type CandidateReviewGroup,
} from './review-diff.js';

interface CandidateReviewDisplayProps {
  readonly currentBlocks?: DraftDocument['blocks'];
  readonly apply: () => Promise<void>;
  readonly disclosureMode?: AppDisclosureMode;
  readonly baseVersion: VersionDocument | null;
  readonly cancel: () => Promise<void>;
  readonly candidateId: string;
  readonly conflicts: readonly CandidateConflictItem[];
  readonly discard: () => Promise<void>;
  readonly loadCandidate: (candidateId: string) => Promise<void>;
  readonly onClose: () => void;
  readonly pending: boolean;
  readonly preview: CandidatePreview | null;
  readonly previewRequest: MutableRefObject<string | null>;
  readonly providers: readonly ProviderSummary[];
  readonly readOnly: boolean;
  readonly reviewGroups: readonly CandidateReviewGroup[];
  readonly saveSkeletonEdit: (payload: SkeletonCandidateOutput) => Promise<void>;
  readonly onSkeletonEditError: (message: string) => void;
  readonly sceneBeats: readonly SceneBeat[];
  readonly selectedBeats: Set<string>;
  readonly selectedBlocks: Set<string>;
  readonly selectedDocument: CandidateDocument | null;
  readonly semanticReviewPanel?: ReactNode;
  readonly selectedRun: GenerationRun | null;
  readonly selection: CandidateSelection | null;
  readonly selectionMode: CandidateSelectionMode;
  readonly skeletonEndingHook: string;
  readonly skeletonTendency: string;
  readonly startGeneration: (continuationOfRunId?: string | null) => Promise<void>;
  readonly status: string;
  readonly undo: () => Promise<void>;
  readonly undoPreview: CandidateUndoPreview | null;
  readonly setAcknowledgeStaleSkeleton: (value: boolean) => void;
  readonly setCandidateId: (value: string) => void;
  readonly setChapterSource: (value: ChapterGenerationSource) => void;
  readonly setGenerationMode: (value: GenerationMode) => void;
  readonly setSelectedBeats: (value: Set<string>) => void;
  readonly setSelectedBlocks: (value: Set<string>) => void;
  readonly setSelectedSkeletonId: (value: string) => void;
  readonly setSelectionMode: (value: CandidateSelectionMode) => void;
  readonly setSkeletonEndingHook: (value: string) => void;
  readonly setSkeletonTendency: (value: string) => void;
}

export function CandidateReviewDisplay(props: CandidateReviewDisplayProps) {
  const {
    apply,
    baseVersion,
    cancel,
    candidateId,
    conflicts,
    discard,
    loadCandidate,
    onClose,
    pending,
    preview,
    previewRequest,
    providers,
    readOnly,
    reviewGroups,
    saveSkeletonEdit,
    onSkeletonEditError,
    sceneBeats,
    selectedBeats,
    selectedBlocks,
    selectedDocument,
    selectedRun,
    selection,
    selectionMode,
    skeletonEndingHook,
    skeletonTendency,
    startGeneration,
    status,
    undo,
    undoPreview,
    setAcknowledgeStaleSkeleton,
    setCandidateId,
    setChapterSource,
    setGenerationMode,
    setSelectedBeats,
    setSelectedBlocks,
    setSelectedSkeletonId,
    setSelectionMode,
    setSkeletonEndingHook,
    setSkeletonTendency,
  } = props;

  return (
    <>
      <div className="filter-bar candidate-review-filter">
        <select
          aria-label="选择建议稿"
          data-candidate-preview-select
          value={candidateId}
          onChange={(event) => {
            setCandidateId(event.target.value);
            void loadCandidate(event.target.value);
          }}
        >
          {reviewGroups.map((group) => (
            <optgroup key={group.id} label={group.label}>
              {group.candidates.map((candidate) => (
                <option
                  data-status={candidate.status}
                  key={candidate.candidateId}
                  value={candidate.candidateId}
                >
                  {candidate.title} · {candidateTypeLabel(candidate.candidateType)} ·{' '}
                  {candidateCompletenessLabel(candidate.completeness)} ·{' '}
                  {candidateStatusLabel(candidate.status)}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        <button
          data-cancel-candidate-preview
          type="button"
          disabled={!previewRequest.current}
          onClick={() => void cancel()}
        >
          取消计算
        </button>
        <button
          data-discard-candidate
          type="button"
          disabled={
            readOnly || pending || !selectedDocument || selectedDocument.status !== 'pending'
          }
          onClick={() => void discard()}
        >
          丢弃建议稿
        </button>
      </div>
      <p
        className="feature-status"
        data-candidate-preview-status
        data-candidate-apply-status
        role="status"
      >
        {status}
      </p>
      {selectedRun && props.disclosureMode !== 'beginner' ? (
        <details data-candidate-technical-details>
          <summary>技术详情</summary>
          <dl className="generation-provenance" data-selected-candidate-provenance>
            <div>
              <dt>来源任务</dt>
              <dd>{selectedRun.runId}</dd>
            </div>
            <div>
              <dt>智能连接 / 模型</dt>
              <dd>
                {providers.find((provider) => provider.id === selectedRun.providerId)?.name ??
                  selectedRun.providerId}{' '}
                / {selectedRun.actualModel}
              </dd>
            </div>
            <div>
              <dt>生成指令版本</dt>
              <dd>
                {selectedRun.promptId} · 第 {selectedRun.promptVersion} 版
              </dd>
            </div>
            <div>
              <dt>输出方式</dt>
              <dd>
                {generationOutputModeLabel(selectedRun.outputMode)} ·{' '}
                {generationSupportLabel(selectedRun.supportStatus)}
              </dd>
            </div>
          </dl>
        </details>
      ) : null}
      {selectedDocument?.candidateType === 'skeleton' ? (
        <CandidateSkeletonReview
          candidate={selectedDocument}
          discard={discard}
          endingHook={skeletonEndingHook}
          readOnly={readOnly}
          save={saveSkeletonEdit}
          onEditError={onSkeletonEditError}
          setAcknowledgeStaleSkeleton={setAcknowledgeStaleSkeleton}
          setChapterSource={setChapterSource}
          setEndingHook={setSkeletonEndingHook}
          setGenerationMode={setGenerationMode}
          setSelectedSkeletonId={setSelectedSkeletonId}
          setTendency={setSkeletonTendency}
          tendency={skeletonTendency}
        />
      ) : null}
      {selectedDocument &&
      selectedDocument.candidateType !== 'skeleton' &&
      selectedDocument.structureReview ? (
        <details data-candidate-structure-review open>
          <summary>采用前结构核对（仅检查正文与计划的关联）</summary>
          <p>关联完整只说明模型标注了对应场景，不证明实际写出了动机、事件结果或伏笔。</p>
          {selectedDocument.structureReview.planSource === 'unavailable' ? (
            <p>本次没有可追溯的场景列表，请按作者目标核对正文。</p>
          ) : (
            <ul>
              {selectedDocument.structureReview.beats.map((beat) => (
                <li key={beat.beatId}>
                  {beat.label} ·{' '}
                  {beat.state === 'linked'
                    ? '有关联正文'
                    : beat.state === 'missing_link'
                      ? '缺少关联，请核对'
                      : '无法自动核对，请阅读正文'}
                </li>
              ))}
            </ul>
          )}
          {selectedDocument.structureReview.emptyProseBlockCount > 0 ? (
            <p>空正文段落 {selectedDocument.structureReview.emptyProseBlockCount} 个。</p>
          ) : null}
          {selectedDocument.structureReview.unrecognizedLinkCount > 0 ? (
            <p>
              有 {selectedDocument.structureReview.unrecognizedLinkCount}{' '}
              个关联未出现在原计划中，请核对。
            </p>
          ) : null}
        </details>
      ) : null}
      {props.semanticReviewPanel}
      {preview?.candidate.completeness === 'partial' ? (
        <div className="safety-inline partial-candidate-actions" data-candidate-preview-warning>
          <span>不完整建议稿只能按正文段落或场景采用，不能整稿替换。</span>
          {preview.candidate.candidateType === 'full' && preview.candidate.generationRunId ? (
            <button
              data-continue-partial-candidate
              type="button"
              disabled={pending || readOnly}
              onClick={() => void startGeneration(preview.candidate.generationRunId)}
            >
              继续生成
            </button>
          ) : null}
          <button type="button" onClick={onClose}>
            返回编辑器手动补全
          </button>
        </div>
      ) : null}
      {preview ? (
        <>
          <div className="candidate-summary">
            <span>结构差异 {preview.structure.length}</span>
            <span>字符差异块 {preview.characterDiffs.length}</span>
            <span>{preview.execution.chapterCharacters}字符</span>
          </div>
          <ReviewDiffPanel
            baseText={baseVersion?.blocks.map((block) => block.text).join('\n\n')}
            baseTitle={baseVersion?.title}
            comparisonText={preview.candidate.blocks.map((block) => block.text).join('\n\n')}
            comparisonTitle={preview.candidate.title}
            currentText={preview.draft.blocks.map((block) => block.text).join('\n\n')}
            currentTitle="当前已保存稿"
            marker="candidate"
          />
          <div className="candidate-apply-panel" data-candidate-apply-panel>
            <div className="candidate-apply-panel__heading">
              <h3>确认采用</h3>
              <p>按段落或场景挑选，也可以采用整稿。锁定段落会继续受到保护。</p>
            </div>
            <label>
              采用范围
              <select
                data-candidate-apply-mode
                value={selectionMode}
                onChange={(event) => setSelectionMode(event.target.value as typeof selectionMode)}
              >
                <option value="all" disabled={preview.candidate.completeness === 'partial'}>
                  整稿
                </option>
                <option value="blocks">按正文段落</option>
                <option value="scene-beats">按场景</option>
              </select>
            </label>
            {selectionMode === 'blocks' ? (
              <div className="candidate-choice-list">
                {preview.candidate.blocks.map((block, index) => (
                  <label key={block.candidateBlockId}>
                    <input
                      type="checkbox"
                      checked={selectedBlocks.has(block.candidateBlockId)}
                      onChange={(event) =>
                        setSelectedBlocks(
                          toggleSelectionSet(
                            selectedBlocks,
                            block.candidateBlockId,
                            event.target.checked,
                          ),
                        )
                      }
                    />
                    正文段落 {index + 1} · {block.text.slice(0, 80)}
                  </label>
                ))}
              </div>
            ) : null}
            {selectionMode === 'scene-beats' ? (
              <div className="candidate-choice-list">
                {[
                  ...new Set(
                    preview.candidate.blocks.flatMap((block) =>
                      block.beatId ? [block.beatId] : [],
                    ),
                  ),
                ].map((beatId) => (
                  <label key={beatId}>
                    <input
                      type="checkbox"
                      checked={selectedBeats.has(beatId)}
                      onChange={(event) =>
                        setSelectedBeats(
                          toggleSelectionSet(selectedBeats, beatId, event.target.checked),
                        )
                      }
                    />
                    {sceneBeatReviewLabel(sceneBeats, beatId)}
                  </label>
                ))}
              </div>
            ) : null}
            <div className="inline-actions">
              <button
                className="primary-button"
                data-apply-candidate
                disabled={
                  !selection || pending || readOnly || preview.candidate.status !== 'pending'
                }
                type="button"
                onClick={() => void apply()}
              >
                采用所选内容
              </button>
              <button
                data-undo-candidate-apply
                disabled={!undoPreview?.canUndo || readOnly || pending}
                type="button"
                onClick={() => void undo()}
              >
                撤销本次应用
              </button>
            </div>
          </div>
        </>
      ) : null}
      {conflicts.length ? (
        <>
          <details data-changed-conflict-blocks>
            <summary>只看生成后有改动的段落</summary>
            <ChangedParagraphs conflicts={conflicts} blocks={props.currentBlocks ?? []} />
          </details>
          <ul
            className="candidate-conflicts"
            data-candidate-conflict-list
            aria-label="候选内容冲突"
          >
            {conflicts.map((conflict, index) => (
              <li key={`${conflict.kind}-${index}`}>
                {candidateConflictLabel(conflict.kind)}
                <details>
                  <summary>技术详情</summary>
                  <p>
                    {conflict.kind} · {conflict.message}
                  </p>
                </details>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </>
  );
}
function ChangedParagraphs({
  conflicts,
  blocks,
}: {
  conflicts: readonly CandidateConflictItem[];
  blocks: DraftDocument['blocks'];
}) {
  const ids = new Set(
    conflicts
      .filter(
        (item) =>
          item.kind === 'hash' ||
          item.kind === 'missing-block' ||
          (item.expectedHash !== null &&
            item.actualHash !== null &&
            item.expectedHash !== item.actualHash),
      )
      .map((item) => item.logicalBlockId)
      .filter((id) => id !== null),
  );
  if (!ids.size) return <p>冲突记录未定位到具体改动段落，请查看完整差异。</p>;
  const positions = new Map(
    blocks.map((block, index) => [block.logicalBlockId, { text: block.text, index }]),
  );
  return (
    <ol>
      {Array.from(ids, (id) => {
        const current = positions.get(id);
        return (
          <li key={id}>
            {current ? '第' + (current.index + 1) + '段 · ' + current.text : '段落已移除或无法定位'}
          </li>
        );
      })}
    </ol>
  );
}

function generationOutputModeLabel(mode: string): string {
  const labels: Readonly<Record<string, string>> = {
    structured: '结构化结果',
    text: '文本结果',
    stream: '逐步生成',
    streaming: '逐步生成',
  };
  return labels[mode] ?? '已记录';
}

function generationSupportLabel(status: string): string {
  const labels: Readonly<Record<string, string>> = {
    supported: '完全支持',
    partial: '部分支持',
    degraded: '兼容模式',
    unsupported: '不支持',
  };
  return labels[status] ?? '兼容状态已记录';
}
