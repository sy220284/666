import type { CandidateDocument, SkeletonCandidateOutput } from '@worldforge/contracts';

import type { ChapterGenerationSource, GenerationMode } from './generation-studio.js';
import { readSkeletonForm } from './skeleton-editor-form.js';

type SkeletonCandidate = Extract<CandidateDocument, { candidateType: 'skeleton' }>;

interface CandidateSkeletonReviewProps {
  readonly candidate: SkeletonCandidate;
  readonly readOnly: boolean;
  readonly tendency: string;
  readonly endingHook: string;
  readonly save: (payload: SkeletonCandidateOutput) => Promise<void>;
  readonly onEditError: (message: string) => void;
  readonly discard: () => Promise<void>;
  readonly setAcknowledgeStaleSkeleton: (value: boolean) => void;
  readonly setChapterSource: (value: ChapterGenerationSource) => void;
  readonly setGenerationMode: (value: GenerationMode) => void;
  readonly setSelectedSkeletonId: (value: string) => void;
  readonly setEndingHook: (value: string) => void;
  readonly setTendency: (value: string) => void;
}

function renderTextRows(prefix: string, values: readonly string[]) {
  return [...values, ''].map((value, index) => (
    <label key={index}>
      条目 {index + 1}
      <textarea name={`${prefix}-${index}`} maxLength={4_096} defaultValue={value} />
    </label>
  ));
}

export function CandidateSkeletonReview({
  candidate,
  readOnly,
  tendency,
  endingHook,
  save,
  onEditError,
  discard,
  setAcknowledgeStaleSkeleton,
  setChapterSource,
  setGenerationMode,
  setSelectedSkeletonId,
  setEndingHook,
  setTendency,
}: CandidateSkeletonReviewProps) {
  return (
    <section className="skeleton-review" data-skeleton-review>
      <header>
        <div>
          <h3>{candidate.title}</h3>
          <p>
            修订 {candidate.skeletonRevision} ·{' '}
            {candidate.editedBy === 'author' ? '作者修订' : 'AI 初稿'} · 来源
            {candidate.sourceState === 'stale' ? '已变化' : '有效'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setGenerationMode('chapter');
            setChapterSource('skeleton_candidate');
            setSelectedSkeletonId(candidate.candidateId);
            setAcknowledgeStaleSkeleton(false);
          }}
        >
          用于生成正文
        </button>
      </header>
      <form
        key={candidate.skeletonRevisionId}
        data-skeleton-edit-form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (readOnly || candidate.status !== 'pending') return;
          const result = readSkeletonForm(
            candidate.structuredPayload,
            new FormData(event.currentTarget),
          );
          if (!result.ok) {
            onEditError(result.message);
            return;
          }
          void save(result.payload);
        }}
      >
        <fieldset disabled={readOnly || candidate.status !== 'pending'}>
          <div className="generation-grid">
            <label>
              建议标题
              <input
                name="titleSuggestion"
                maxLength={512}
                defaultValue={candidate.structuredPayload.titleSuggestion ?? ''}
              />
            </label>
            <label>
              叙事倾向
              <input
                name="tendency"
                data-edit-skeleton-tendency
                required
                maxLength={512}
                value={tendency}
                onChange={(event) => setTendency(event.target.value)}
              />
            </label>
            <label>
              收尾钩子
              <textarea
                name="endingHook"
                data-edit-skeleton-ending-hook
                required
                maxLength={16_384}
                rows={3}
                value={endingHook}
                onChange={(event) => setEndingHook(event.target.value)}
              />
            </label>
          </div>
          <ol className="skeleton-beat-list">
            {candidate.structuredPayload.beats
              .map((beat, index) => ({ beat, index }))
              .sort((left, right) => left.beat.order - right.beat.order)
              .map(({ beat, index }) => {
                const prefix = `beat-${index}`;
                return (
                  <li key={beat.beatId}>
                    <details>
                      <summary>
                        {beat.order}. {beat.event}
                      </summary>
                      <label>
                        场景顺序
                        <input
                          name={`${prefix}-order`}
                          type="number"
                          min={1}
                          step={1}
                          required
                          defaultValue={beat.order}
                        />
                      </label>
                      <label>
                        事件
                        <textarea
                          name={`${prefix}-event`}
                          required
                          maxLength={16_384}
                          defaultValue={beat.event}
                        />
                      </label>
                      <label>
                        原因
                        <textarea
                          name={`${prefix}-cause`}
                          required
                          maxLength={16_384}
                          defaultValue={beat.cause}
                        />
                      </label>
                      <label>
                        结果
                        <textarea
                          name={`${prefix}-consequence`}
                          required
                          maxLength={16_384}
                          defaultValue={beat.consequence}
                        />
                      </label>
                      <label>
                        场景过渡
                        <textarea
                          name={`${prefix}-transition`}
                          maxLength={4_096}
                          defaultValue={beat.transitionToNext ?? ''}
                        />
                      </label>
                      <div>
                        <strong>信息揭示</strong>
                        {renderTextRows(`${prefix}-release`, beat.informationReleased)}
                      </div>
                      <div>
                        <strong>人物意图</strong>
                        {[...beat.characterIntentions, { characterId: '', intention: '' }].map(
                          (item, itemIndex) => (
                            <div className="generation-grid" key={itemIndex}>
                              <label>
                                人物标识
                                <input
                                  name={`${prefix}-character-${itemIndex}`}
                                  maxLength={128}
                                  defaultValue={item.characterId}
                                />
                              </label>
                              <label>
                                行为意图
                                <textarea
                                  name={`${prefix}-intention-${itemIndex}`}
                                  maxLength={4_096}
                                  defaultValue={item.intention}
                                />
                              </label>
                            </div>
                          ),
                        )}
                      </div>
                    </details>
                  </li>
                );
              })}
          </ol>
          <details>
            <summary>创作风险</summary>
            {renderTextRows('risk', candidate.structuredPayload.risks)}
          </details>
          <p>清空非必填条目即可移除；可在末尾空白行新增条目。</p>
          <div className="inline-actions">
            <button
              className="primary-button"
              data-save-skeleton-revision
              type="submit"
              disabled={!tendency.trim() || !endingHook.trim()}
            >
              保存作者修订
            </button>
          </div>
        </fieldset>
      </form>
      <div className="inline-actions">
        <button
          data-discard-candidate
          type="button"
          disabled={readOnly || candidate.status !== 'pending'}
          onClick={() => void discard()}
        >
          丢弃骨架
        </button>
      </div>
      <p className="safety-inline">
        生成正文使用已保存的骨架修订，编辑完成请先保存。修改情节将清除不再适用的模型推演，已编辑的骨架仍可用于正文生成。
      </p>
      <p className="safety-inline">
        情节骨架不会直接进入正文差异、采用、历史版本或定稿；请先用它生成正文建议稿。
      </p>
    </section>
  );
}
