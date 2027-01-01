import type { ReactNode } from 'react';
import type { MemoryRecallSelection } from '@worldforge/contracts';
import type {
  CandidateSummary,
  GenerationIntent,
  GenerationRun,
  ProviderSummary,
  SceneBeat,
} from '@worldforge/contracts';

import { ChapterContextPreview, type PreviewScope } from './chapter-context-preview.js';
import { buildChapterIntent } from './generation-start.js';
import type { AppDisclosureMode } from '../../shell/app-shell-model.js';
import { candidateTypeLabel } from './review-diff.js';
import { appendRewritePreset, rewritePresets } from './rewrite-presets.js';

import type {
  GenerationMode,
  ChapterGenerationSource,
  MergeMappingMode,
} from './generation-modes.js';
export type {
  GenerationMode,
  ChapterGenerationSource,
  MergeMappingMode,
} from './generation-modes.js';

interface GenerationStudioProps {
  readonly chapterWorkflow?: ReactNode;
  readonly previewScope?: PreviewScope;
  readonly memoryRecallSelection?: MemoryRecallSelection | undefined;
  readonly onMemoryRecallSelectionChange?:
    ((value: MemoryRecallSelection | undefined) => void) | undefined;
  readonly activeRun: GenerationRun | null;
  readonly disclosureMode?: AppDisclosureMode;
  readonly acknowledgeStaleSkeleton: boolean;
  readonly candidateCount: number;
  readonly chapterGoal: string;
  readonly chapterSource: ChapterGenerationSource;
  readonly generationInstruction: string;
  readonly generationMode: GenerationMode;
  readonly generationStatus: string;
  readonly lastGenerationIntent: GenerationIntent | null;
  readonly mergeBeatSources: Readonly<Record<string, string>>;
  readonly mergeCandidateIds: ReadonlySet<string>;
  readonly mergeMappingMode: MergeMappingMode;
  readonly pending: boolean;
  readonly proseCandidates: readonly CandidateSummary[];
  readonly providers: readonly ProviderSummary[];
  readonly providerId: string;
  readonly readOnly: boolean;
  readonly sceneBeats: readonly SceneBeat[];
  readonly selectedSkeletonId: string;
  readonly skeletonCandidates: readonly Extract<CandidateSummary, { candidateType: 'skeleton' }>[];
  readonly targetCharacters: number;
  readonly tendency: string;
  readonly onAcknowledgeStaleSkeletonChange: (value: boolean) => void;
  readonly onCancelGeneration: () => void;
  readonly onCandidateCountChange: (value: number) => void;
  readonly onChapterGoalChange: (value: string) => void;
  readonly onChapterSourceChange: (value: ChapterGenerationSource) => void;
  readonly onDecidePartial: (decision: 'save' | 'discard') => void;
  readonly onGenerationInstructionChange: (value: string) => void;
  readonly onGenerationModeChange: (value: GenerationMode) => void;
  readonly onMergeBeatSourceChange: (beatId: string, source: string) => void;
  readonly onMergeCandidateChange: (candidateId: string, included: boolean) => void;
  readonly onMergeMappingModeChange: (value: MergeMappingMode) => void;
  readonly onProviderIdChange: (value: string) => void;
  readonly onRetryRewrite: () => void;
  readonly onSelectedSkeletonChange: (value: string) => void;
  readonly onRewriteChapter?: () => void;
  readonly onStartGeneration: () => void;
  readonly onTargetCharactersChange: (value: number) => void;
  readonly onTendencyChange: (value: string) => void;
}

export function GenerationStudio(props: GenerationStudioProps) {
  const {
    activeRun,
    acknowledgeStaleSkeleton,
    candidateCount,
    chapterGoal,
    chapterSource,
    generationInstruction,
    generationMode,
    generationStatus,
    lastGenerationIntent,
    mergeBeatSources,
    mergeCandidateIds,
    mergeMappingMode,
    pending,
    proseCandidates,
    providers,
    providerId,
    readOnly,
    sceneBeats,
    selectedSkeletonId,
    skeletonCandidates,
    targetCharacters,
    tendency,
  } = props;

  const skeleton = skeletonCandidates.find((item) => item.candidateId === selectedSkeletonId);
  const activeProvider = providers.find(
    (provider) => provider.id === (activeRun?.providerId ?? providerId),
  );
  const planInUse =
    activeProvider?.protocol === 'openai_compatible' && Boolean(activeProvider.options.chatgptPlan);

  return (
    <section className="generation-studio" data-generation-studio>
      <header>
        <div>
          <h3>生成任务</h3>
          <p>选择本次写作任务，补充要求后开始生成。</p>
          {planInUse ? (
            <p data-chatgpt-plan-in-use>
              使用 ChatGPT 套餐 ·{' '}
              <a href="https://chatgpt.com/settings/usage" target="_blank" rel="noreferrer">
                管理用量
              </a>
            </p>
          ) : null}
        </div>
        <span
          className="generation-run-state"
          data-generation-run-status
          data-status={activeRun?.status ?? 'idle'}
          role="status"
          aria-live="polite"
        >
          {generationStatus}
        </span>
      </header>
      <div className="generation-primary-actions" data-generation-primary-actions>
        <button
          type="button"
          aria-pressed={generationMode === 'skeleton'}
          onClick={() => props.onGenerationModeChange('skeleton')}
        >
          规划这一章
        </button>
        <button
          type="button"
          aria-pressed={generationMode === 'chapter'}
          onClick={() => props.onGenerationModeChange('chapter')}
        >
          生成这一章
        </button>
        <button
          type="button"
          aria-pressed={generationMode === 'rewrite'}
          onClick={() => props.onGenerationModeChange('rewrite')}
        >
          改写选中内容
        </button>
        <button
          type="button"
          aria-pressed={generationMode === 'merge'}
          onClick={() => props.onGenerationModeChange('merge')}
        >
          融合建议稿
        </button>
      </div>
      {generationMode === 'chapter' ? (
        <details data-chapter-source-preview>
          <summary>核对本章创作来源</summary>
          {chapterSource === 'direct_chapter_goal' ? (
            <p>本章目标 · {chapterGoal.trim() || '尚未填写'}</p>
          ) : null}
          {chapterSource === 'skeleton_candidate' ? (
            <p>
              章节骨架 ·{' '}
              {skeleton
                ? `${skeleton.title} · 第 ${skeleton.skeletonRevision} 版`
                : '请在高级设置中选择骨架'}
              {skeleton?.sourceState === 'stale' ? ' · 来源已变化，请先核对' : ''}
            </p>
          ) : null}
          {chapterSource === 'canonical_scene_beats' ? (
            <>
              <p>已确认场景 · {sceneBeats.length} 个</p>
              <ol>
                {sceneBeats.map((beat) => (
                  <li key={beat.id}>
                    {beat.title} · {beat.goal || '未填写目标'}
                  </li>
                ))}
              </ol>
            </>
          ) : null}
          <p>前文摘要只使用本章之前的定稿。请核对目标、骨架和设定中是否提前透露了后续情节。</p>
          {props.previewScope ? (
            <ChapterContextPreview
              {...props.previewScope}
              providers={providers}
              providerId={providerId}
              intent={buildChapterIntent(props)}
              onMemoryRecallSelectionChange={props.onMemoryRecallSelectionChange}
              readOnly={readOnly}
              onAddNote={(text) =>
                props.onGenerationInstructionChange(
                  [generationInstruction.trim(), text].filter(Boolean).join('\n'),
                )
              }
            />
          ) : null}
        </details>
      ) : null}
      <div className="generation-brief" aria-label="本次生成设置">
        {generationMode === 'chapter' && (
          <>
            <span>目标 {targetCharacters} 字</span>
            <span>
              来源 ·{' '}
              {chapterSource === 'direct_chapter_goal'
                ? '本章目标'
                : chapterSource === 'canonical_scene_beats'
                  ? `已确认场景（${sceneBeats.length}）`
                  : (skeleton?.title ?? '待选择章节骨架')}
            </span>
          </>
        )}
        {generationMode === 'skeleton' && <span>生成 {candidateCount} 份骨架</span>}
        {generationMode === 'merge' && <span>已选 {mergeCandidateIds.size} 份建议稿</span>}
        <span>生成结果先存为建议稿，采用后才会写入正文。</span>
      </div>
      <details className="generation-advanced-settings" data-generation-advanced-settings>
        <summary>高级设置与来源</summary>
        <div className="generation-grid">
          <label>
            任务
            <select
              data-generation-mode
              value={generationMode}
              onChange={(event) =>
                props.onGenerationModeChange(event.target.value as GenerationMode)
              }
            >
              <option value="skeleton">生成章节骨架</option>
              <option value="chapter">生成正文</option>
              <option value="rewrite">快速改写</option>
              <option value="merge">融合建议稿</option>
            </select>
          </label>
          {props.disclosureMode !== 'beginner' ? (
            <label>
              智能连接
              <select
                data-generation-provider
                value={providerId}
                onChange={(event) => props.onProviderIdChange(event.target.value)}
              >
                <option value="">按任务自动选择</option>
                {providers.map((provider) => (
                  <option key={provider.id} value={provider.id}>
                    {provider.name} · {provider.model}
                    {provider.protocol === 'openai_compatible' && provider.options.chatgptPlan
                      ? ' · 套餐额度'
                      : ''}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {generationMode === 'chapter' ? (
            <label>
              正文来源
              <select
                data-chapter-generation-source
                value={chapterSource}
                onChange={(event) =>
                  props.onChapterSourceChange(event.target.value as ChapterGenerationSource)
                }
              >
                <option value="direct_chapter_goal">直接使用本章目标</option>
                <option value="skeleton_candidate">已选章节骨架</option>
                <option value="canonical_scene_beats">已确认场景</option>
              </select>
            </label>
          ) : null}
          {generationMode === 'skeleton' ? (
            <>
              <label>
                候选数
                <input
                  data-skeleton-candidate-count
                  type="number"
                  min={1}
                  max={5}
                  value={candidateCount}
                  onChange={(event) =>
                    props.onCandidateCountChange(
                      Math.max(1, Math.min(5, Number(event.target.value) || 1)),
                    )
                  }
                />
              </label>
              <label>
                叙事倾向（可选）
                <input
                  data-skeleton-tendency
                  value={tendency}
                  onChange={(event) => props.onTendencyChange(event.target.value)}
                />
              </label>
            </>
          ) : null}
          {generationMode === 'chapter' && chapterSource === 'skeleton_candidate' ? (
            <label>
              章节骨架
              <select
                data-selected-skeleton
                value={selectedSkeletonId}
                onChange={(event) => props.onSelectedSkeletonChange(event.target.value)}
              >
                <option value="">请选择</option>
                {skeletonCandidates.map((candidate) => (
                  <option key={candidate.candidateId} value={candidate.candidateId}>
                    {candidate.title} · 修订 {candidate.skeletonRevision}
                    {candidate.sourceState === 'stale' ? ' · 来源已变化' : ''}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {generationMode === 'chapter' ? (
            <label>
              目标字数
              <input
                data-generation-target-characters
                type="number"
                min={100}
                max={200_000}
                step={100}
                value={targetCharacters}
                onChange={(event) =>
                  props.onTargetCharactersChange(
                    Math.max(100, Math.min(200_000, Number(event.target.value) || 100)),
                  )
                }
              />
            </label>
          ) : null}
        </div>
      </details>
      {(generationMode === 'skeleton' ||
        (generationMode === 'chapter' && chapterSource === 'direct_chapter_goal')) && (
        <label className="generation-wide-field">
          本章目标
          <textarea
            data-generation-chapter-goal
            rows={3}
            value={chapterGoal}
            onChange={(event) => props.onChapterGoalChange(event.target.value)}
            placeholder="输入本章的创作要求。"
          />
        </label>
      )}
      {generationMode === 'rewrite' && (
        <label className="generation-wide-field">
          选择改写目标
          <select
            data-rewrite-preset
            value=""
            disabled={pending || readOnly}
            onChange={(event) => {
              if (event.target.value === '') return;
              props.onGenerationInstructionChange(
                appendRewritePreset(generationInstruction, Number(event.target.value)),
              );
            }}
          >
            <option value="">切换目标会替换旧目标，保留自定义指令</option>
            {rewritePresets.map((preset, index) => (
              <option
                key={preset.label}
                value={index}
                disabled={
                  appendRewritePreset(generationInstruction, index) === generationInstruction
                }
              >
                {preset.label}
              </option>
            ))}
          </select>
        </label>
      )}
      {generationMode === 'rewrite' ||
      generationMode === 'merge' ||
      generationMode === 'chapter' ? (
        <label className="generation-wide-field">
          {generationMode === 'rewrite'
            ? '改写指令'
            : generationMode === 'merge'
              ? '融合偏好（可选）'
              : '风格补充（可选）'}
          <textarea
            data-generation-instruction
            rows={2}
            value={generationInstruction}
            onChange={(event) => props.onGenerationInstructionChange(event.target.value)}
            placeholder={
              generationMode === 'rewrite' ? '输入本次改写要求。' : '只填写本次任务需要的额外要求。'
            }
          />
        </label>
      ) : null}
      {generationMode === 'chapter' &&
      chapterSource === 'skeleton_candidate' &&
      skeleton?.sourceState === 'stale' ? (
        <label className="safety-inline generation-acknowledgement">
          <input
            type="checkbox"
            checked={acknowledgeStaleSkeleton}
            onChange={(event) => props.onAcknowledgeStaleSkeletonChange(event.target.checked)}
          />
          我已知晓已确认场景或基础稿已变化，仍使用此章节骨架生成正文
        </label>
      ) : null}
      {generationMode === 'merge' ? (
        <fieldset className="candidate-choice-list" data-merge-candidate-picker>
          <legend>融合来源映射</legend>
          {sceneBeats.length ? (
            <label>
              映射方式
              <select
                data-merge-mapping-mode
                value={mergeMappingMode}
                onChange={(event) =>
                  props.onMergeMappingModeChange(event.target.value as MergeMappingMode)
                }
              >
                <option value="beat">按已确认场景</option>
                <option value="segment">按建议稿片段</option>
              </select>
            </label>
          ) : null}
          {mergeMappingMode === 'beat' && sceneBeats.length ? (
            sceneBeats.map((beat) => (
              <label key={beat.id}>
                {beat.title}
                <select
                  value={mergeBeatSources[beat.id] ?? ''}
                  onChange={(event) => props.onMergeBeatSourceChange(beat.id, event.target.value)}
                >
                  <option value="">不参与本次融合</option>
                  <option value="current_draft">保留当前稿</option>
                  {proseCandidates.map((candidate) => (
                    <option key={candidate.candidateId} value={candidate.candidateId}>
                      {candidate.title} · {candidateTypeLabel(candidate.candidateType)}
                    </option>
                  ))}
                </select>
              </label>
            ))
          ) : (
            <>
              <p>选择至少两个正文建议稿；建议稿没有关联场景时使用此模式。</p>
              {proseCandidates.map((candidate) => (
                <label key={candidate.candidateId}>
                  <input
                    type="checkbox"
                    checked={mergeCandidateIds.has(candidate.candidateId)}
                    onChange={(event) =>
                      props.onMergeCandidateChange(candidate.candidateId, event.target.checked)
                    }
                  />
                  {candidate.title} · {candidateTypeLabel(candidate.candidateType)} ·{' '}
                  {candidate.completeness}
                </label>
              ))}
            </>
          )}
        </fieldset>
      ) : null}
      {generationMode === 'rewrite' ? (
        <p className="feature-status">
          支持连续多段选区。锁定段落和分隔线不能跨选，未选中文字时不会发送整章。
        </p>
      ) : null}
      {generationMode === 'chapter' ? props.chapterWorkflow : null}
      <div className="inline-actions">
        <button
          className="primary-button"
          data-start-generation
          type="button"
          disabled={
            pending || readOnly || activeRun?.status === 'queued' || activeRun?.status === 'running'
          }
          onClick={props.onStartGeneration}
        >
          {generationMode === 'skeleton'
            ? '规划这一章'
            : generationMode === 'chapter'
              ? '生成这一章'
              : generationMode === 'rewrite'
                ? '改写选中内容'
                : '开始融合'}
        </button>
        <button
          type="button"
          hidden={generationMode !== 'rewrite' || !props.onRewriteChapter}
          disabled={
            pending || readOnly || activeRun?.status === 'queued' || activeRun?.status === 'running'
          }
          onClick={props.onRewriteChapter}
        >
          改写整章…
        </button>
        <button
          data-cancel-generation
          type="button"
          disabled={!activeRun || (activeRun.status !== 'queued' && activeRun.status !== 'running')}
          onClick={props.onCancelGeneration}
        >
          取消生成
        </button>
        {activeRun?.partialStatus === 'available' ? (
          <>
            <button
              type="button"
              data-save-partial-candidate
              onClick={() => props.onDecidePartial('save')}
            >
              保存部分结果
            </button>
            <button
              type="button"
              data-discard-partial-candidate
              onClick={() => props.onDecidePartial('discard')}
            >
              丢弃部分结果
            </button>
          </>
        ) : null}
        {lastGenerationIntent?.runType === 'rewrite' &&
        lastGenerationIntent.scope.scopeType !== 'candidate_selection' &&
        activeRun?.runType === 'rewrite' &&
        activeRun.status !== 'queued' &&
        activeRun.status !== 'running' ? (
          <button
            data-retry-rewrite
            type="button"
            disabled={pending || readOnly}
            onClick={props.onRetryRewrite}
          >
            换一个
          </button>
        ) : null}
      </div>
      {activeRun && props.disclosureMode !== 'beginner' ? (
        <details data-generation-technical-details>
          <summary>技术详情</summary>
          <dl className="generation-provenance" data-active-generation-run>
            <div>
              <dt>生成记录</dt>
              <dd>{activeRun.runId}</dd>
            </div>
            <div>
              <dt>生成指令版本</dt>
              <dd>
                {activeRun.promptId} · 第 {activeRun.promptVersion} 版
              </dd>
            </div>
            <div>
              <dt>模型</dt>
              <dd>{activeRun.actualModel}</dd>
            </div>
            <div>
              <dt>兼容状态</dt>
              <dd>{activeRun.supportStatus}</dd>
            </div>
          </dl>
        </details>
      ) : null}
    </section>
  );
}
