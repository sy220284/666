import { useEffect, useMemo, useState } from 'react';

import type { CandidateDocument, CandidateSummary } from '@worldforge/contracts';

import type { RendererBridgeAdapter } from '../../bridge/renderer-bridge-adapter.js';

type SkeletonDocument = Extract<CandidateDocument, { candidateType: 'skeleton' }>;
type SkeletonSummary = Extract<CandidateSummary, { candidateType: 'skeleton' }>;

const conditionLabels = {
  evidence_available: '有参考证据（仍需作者核实）',
  requires_setup: '方案中需要铺垫',
  uncertain: '条件待确认',
} as const;
const foreshadowLabels = {
  plant: '埋设',
  reinforce: '强化',
  reveal: '揭示',
  preserve_secret: '保留秘密',
} as const;

function evidenceText(evidenceIds: readonly string[]) {
  return evidenceIds.length ? `引用 ${evidenceIds.length} 条创作上下文来源` : '未引用既有证据';
}

export function SkeletonBranchCard({
  candidate,
  selected,
  onChoose,
}: {
  readonly candidate: SkeletonDocument;
  readonly selected: boolean;
  readonly onChoose: (candidateId: string) => void;
}) {
  const payload = candidate.structuredPayload;
  const analysis = payload.branchAnalysis;
  const beatLabels = new Map(payload.beats.map((beat) => [beat.beatId, `节拍 ${beat.order}`]));
  const linkedBeatLabels = (ids: readonly string[]) =>
    ids.map((id) => beatLabels.get(id) ?? '未知节拍').join('、');
  return (
    <article className="ledger-record" data-skeleton-branch={candidate.candidateId}>
      <h4>{candidate.title}</h4>
      <p>
        {payload.tendency ? payload.tendency + ' · ' : ''}
        {candidate.sourceState === 'stale' ? '来源已变化，请重新核对' : '当前来源'}
      </p>
      {analysis ? (
        <>
          <p>
            <strong>关键选择：</strong>
            {analysis.distinctChoice}
          </p>
          {analysis.nextGoal ? (
            <p>
              <strong>后续目标：</strong>
              {analysis.nextGoal}
            </p>
          ) : null}
          {analysis.readerExpectation ? (
            <p>
              <strong>读者期待：</strong>
              {analysis.readerExpectation}
            </p>
          ) : null}
          {analysis.tradeoff ? (
            <p>
              <strong>方案收益与代价：</strong>
              {analysis.tradeoff}
            </p>
          ) : null}
          <details>
            <summary>前置条件、伏笔与矛盾</summary>
            <h5>前置条件</h5>
            {analysis.prerequisites.length ? (
              <ul>
                {analysis.prerequisites.map((item, index) => (
                  <li key={index}>
                    {item.condition} · {conditionLabels[item.state]} ·{' '}
                    {evidenceText(item.evidenceIds)}
                    {item.setupBeatIds.length ? ` · ${linkedBeatLabels(item.setupBeatIds)}` : ''}
                  </li>
                ))}
              </ul>
            ) : (
              <p>模型未列出额外条件，不代表不存在风险。</p>
            )}
            <h5>伏笔与揭示时点</h5>
            {analysis.foreshadowing.length ? (
              <ul>
                {analysis.foreshadowing.map((item, index) => (
                  <li key={index}>
                    {foreshadowLabels[item.decision]} · {item.subject} · {item.timing} ·{' '}
                    {evidenceText(item.evidenceIds)}
                    {item.beatIds.length ? ` · ${linkedBeatLabels(item.beatIds)}` : ''}
                  </li>
                ))}
              </ul>
            ) : (
              <p>本方案未列出专门的伏笔操作。</p>
            )}
            <h5>潜在矛盾与修正</h5>
            {analysis.contradictions.length ? (
              <ul>
                {analysis.contradictions.map((item, index) => (
                  <li key={index}>
                    {item.concern} · 建议：{item.mitigation} · {evidenceText(item.evidenceIds)}
                    {item.beatIds.length ? ` · ${linkedBeatLabels(item.beatIds)}` : ''}
                  </li>
                ))}
              </ul>
            ) : (
              <p>模型未指出矛盾；需结合人物和世界设定审阅。</p>
            )}
            <h5>可能产生的后续影响</h5>
            <ul>
              {analysis.projectedConsequences.map((item, index) => (
                <li key={index}>{item}</li>
              ))}
            </ul>
          </details>
        </>
      ) : (
        <p>此骨架没有当前版本的结构化方案推演（旧版或作者修订）；以下仍可按实际节拍比较。</p>
      )}
      <details>
        <summary>事件因果、人物意图与信息揭示</summary>
        <ol>
          {payload.beats
            .toSorted((left, right) => left.order - right.order)
            .map((beat) => (
              <li key={beat.beatId}>
                <strong>{beat.event}</strong>
                <p>原因：{beat.cause}</p>
                <p>预期结果：{beat.consequence}</p>
                {beat.characterIntentions.map((item, index) => (
                  <p key={index}>
                    人物 {item.characterId}：{item.intention}
                  </p>
                ))}
                {beat.informationReleased.length ? (
                  <p>揭示：{beat.informationReleased.join('；')}</p>
                ) : null}
                {beat.transitionToNext ? <p>过渡：{beat.transitionToNext}</p> : null}
              </li>
            ))}
        </ol>
      </details>
      {payload.endingHook ? (
        <p>
          <strong>结尾安排：</strong>
          {payload.endingHook}
        </p>
      ) : null}
      {payload.risks.length ? (
        <p>
          <strong>创作风险：</strong>
          {payload.risks.join('；')}
        </p>
      ) : null}
      <button
        type="button"
        data-skeleton-branch-select={candidate.candidateId}
        disabled={selected || candidate.status !== 'pending'}
        onClick={() => onChoose(candidate.candidateId)}
      >
        {selected ? '当前审阅方案' : '审阅并选择此方案'}
      </button>
    </article>
  );
}

interface Result {
  readonly key: string;
  readonly documents: readonly SkeletonDocument[];
  readonly failed: number;
}

export function SkeletonBranchComparison({
  bridge,
  projectId,
  chapterId,
  candidates,
  selected,
  onChoose,
}: {
  readonly bridge: RendererBridgeAdapter;
  readonly projectId: string;
  readonly chapterId: string;
  readonly candidates: readonly SkeletonSummary[];
  readonly selected: CandidateDocument | null;
  readonly onChoose: (candidateId: string) => void;
}) {
  const runId =
    (selected?.candidateType === 'skeleton' ? selected.generationRunId : null) ??
    candidates[0]?.generationRunId ??
    null;
  const alternatives = useMemo(
    () => (runId ? candidates.filter((item) => item.generationRunId === runId).slice(0, 5) : []),
    [candidates, runId],
  );
  const key = JSON.stringify([
    projectId,
    chapterId,
    runId,
    alternatives.map((item) => [item.candidateId, item.skeletonRevisionId]),
  ]);
  const [result, setResult] = useState<Result | null>(null);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!alternatives.length) return;
    const controller = new AbortController();
    const load = async () => {
      const outcomes = await Promise.allSettled(
        alternatives.map((item) =>
          bridge.candidate.get(
            { projectId, chapterId, candidateId: item.candidateId },
            {
              mode: 'replace',
              laneKey: `branch-comparison:${projectId}:${chapterId}:${item.candidateId}`,
              signal: controller.signal,
            },
          ),
        ),
      );
      if (controller.signal.aborted) return;
      const documents = outcomes.flatMap((outcome, index) => {
        if (outcome.status !== 'fulfilled' || outcome.value.state !== 'success') return [];
        const data = outcome.value.data;
        const expected = alternatives[index];
        return data.candidateType === 'skeleton' &&
          data.projectId === projectId &&
          data.chapterId === chapterId &&
          data.candidateId === expected?.candidateId &&
          data.skeletonRevisionId === expected.skeletonRevisionId
          ? [data]
          : [];
      });
      setResult({ key, documents, failed: alternatives.length - documents.length });
    };
    void load();
    return () => controller.abort();
  }, [alternatives, bridge, chapterId, key, projectId, retry]);

  if (!alternatives.length) return null;
  const current = result?.key === key ? result : null;
  return (
    <section className="feature-card" data-skeleton-branch-comparison>
      <h3>本批剧情路线比较（{alternatives.length} 个方案）</h3>
      <p>
        模型推演的是可选的未来剧情；引用与节拍关联已经过结构检查，具体合理性由作者裁决。选择仅切换审阅骨架，不修改正文或已确认设定。
      </p>
      {!current ? <p role="status">读取本批路线…</p> : null}
      {current?.failed ? (
        <p role="status">
          {current.failed} 个方案未能按当前修订读取。
          <button
            type="button"
            onClick={() => {
              setResult(null);
              setRetry((value) => value + 1);
            }}
          >
            重试
          </button>
        </p>
      ) : null}
      <div className="ledger-grid">
        {current?.documents.map((document) => (
          <SkeletonBranchCard
            key={document.skeletonRevisionId}
            candidate={document}
            selected={selected?.candidateId === document.candidateId}
            onChoose={onChoose}
          />
        ))}
      </div>
    </section>
  );
}
