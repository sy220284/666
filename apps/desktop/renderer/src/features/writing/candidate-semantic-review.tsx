import { useEffect, useRef, useState } from 'react';

import type {
  CandidateBlock,
  CandidateSemanticReview,
  DraftDocument,
  GenerationIntent,
  ProseCandidateDocument,
  ProviderSummary,
} from '@worldforge/contracts';

import type { RendererBridgeAdapter } from '../../bridge/renderer-bridge-adapter.js';
import { authorErrorSummary } from '../../presentation/author-error-message.js';
import { issueTypeLabel } from '../../presentation/author-issue-labels.js';
import { authorStatusLabel } from '../../presentation/author-status-labels.js';
import { sha256Text } from './selection-text-hash.js';

type ReviewIssue = CandidateSemanticReview['issues'][number];
type Range = { readonly start: number; readonly end: number };
interface RepairSelection {
  readonly issueIndex: number;
  readonly blockId: string;
  readonly range: Range | null;
  readonly instruction: string;
}

export interface CandidateSemanticReviewProps {
  readonly candidate: ProseCandidateDocument;
  readonly currentDraft: Pick<DraftDocument, 'draftId' | 'revision'>;
  readonly bridge: RendererBridgeAdapter;
  readonly providers: readonly ProviderSummary[];
  readonly providerId: string;
  readonly onProviderChange: (id: string) => void;
  readonly readOnly: boolean;
  readonly busy: boolean;
  readonly cancelPending?: boolean;
  readonly running: 'validate' | 'rewrite' | null;
  readonly tracked: boolean;
  readonly onPreparingChange: (preparing: boolean) => void;
  readonly relatedCandidate?: {
    readonly title: string;
    readonly label: string;
    readonly open: () => void;
  } | null;
  readonly generationStatus: string;
  readonly onStart: (intent: GenerationIntent) => Promise<void>;
  readonly onCancel: () => Promise<void>;
  readonly onRefresh: () => Promise<void>;
}

function isSplitSurrogate(text: string, offset: number): boolean {
  if (offset <= 0 || offset >= text.length) return false;
  const previous = text.charCodeAt(offset - 1);
  const next = text.charCodeAt(offset);
  return previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff;
}

export function validRepairRange(text: string, range: Range | null): range is Range {
  return Boolean(
    range &&
    Number.isInteger(range.start) &&
    Number.isInteger(range.end) &&
    range.start >= 0 &&
    range.end > range.start &&
    range.end <= text.length &&
    !isSplitSurrogate(text, range.start) &&
    !isSplitSurrogate(text, range.end) &&
    text.slice(range.start, range.end).trim(),
  );
}

export function reviewIssueRange(block: CandidateBlock, issue: ReviewIssue): Range | null {
  const range = issue.rangeHint;
  return issue.candidateBlockId === block.candidateBlockId &&
    issue.quote &&
    validRepairRange(block.text, range) &&
    block.text.slice(range.start, range.end) === issue.quote
    ? range
    : null;
}

export async function candidateRepairIntent(
  candidate: ProseCandidateDocument,
  block: CandidateBlock,
  range: Range,
  instruction: string,
): Promise<GenerationIntent> {
  if (
    !validRepairRange(block.text, range) ||
    !instruction.trim() ||
    !candidate.blocks.some(
      (item) =>
        item.candidateBlockId === block.candidateBlockId && item.contentHash === block.contentHash,
    )
  ) {
    throw new Error('Invalid candidate repair selection.');
  }
  const selectedText = block.text.slice(range.start, range.end);
  const selectedTextHash = await sha256Text(selectedText);
  return {
    runType: 'rewrite',
    scope: {
      scopeType: 'candidate_selection',
      anchor: {
        candidateId: candidate.candidateId,
        expectedCandidateHash: candidate.contentHash,
        candidateBlockId: block.candidateBlockId,
        expectedBlockHash: block.contentHash,
        selectionStart: range.start,
        selectionEnd: range.end,
        selectedTextHash,
      },
    },
    instruction: instruction.trim(),
    targetLanguage: 'zh-CN',
  };
}

export function CandidateSemanticReviewPanel(props: CandidateSemanticReviewProps) {
  const { candidate, currentDraft, readOnly, busy, running, providers, providerId } = props;
  const review = candidate.semanticReview;
  const reviewCurrent =
    review?.freshness === 'current' &&
    review.candidateHash === candidate.contentHash &&
    review.candidateId === candidate.candidateId;
  const baseCurrent =
    candidate.baseDraftId === currentDraft.draftId &&
    candidate.baseDraftRevision === currentDraft.revision;
  const eligible =
    candidate.status === 'pending' && candidate.completeness === 'complete' && baseCurrent;
  const hasProvider = providerId
    ? providers.some((provider) => provider.id === providerId && provider.credentialConfigured)
    : providers.some((provider) => provider.credentialConfigured);
  const [repair, setRepair] = useState<RepairSelection | null>(null);
  const [message, setMessage] = useState('');
  const [starting, setStarting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const request = useRef<AbortController | null>(null);
  const textArea = useRef<HTMLTextAreaElement | null>(null);
  const block = candidate.blocks.find((item) => item.candidateBlockId === repair?.blockId);
  const actionDisabled = readOnly || busy || starting || !eligible || !hasProvider;

  const onPreparingChange = props.onPreparingChange;
  useEffect(
    () => () => {
      if (request.current) {
        request.current.abort();
        onPreparingChange(false);
      }
    },
    [onPreparingChange],
  );
  useEffect(() => {
    if (repair?.range) textArea.current?.setSelectionRange(repair.range.start, repair.range.end);
  }, [repair?.blockId, repair?.range]);

  function selectIssue(issue: ReviewIssue, issueIndex: number): void {
    const selected = candidate.blocks.find(
      (item) => item.candidateBlockId === issue.candidateBlockId,
    );
    setSubmitted(false);
    setRepair({
      issueIndex,
      blockId: selected?.candidateBlockId ?? '',
      range: selected ? reviewIssueRange(selected, issue) : null,
      instruction: issue.suggestion,
    });
    setMessage('请确认实际改写范围和写作要求。不会自动采用，也不会扩大改写范围。');
  }

  async function runAction(operation: (signal: AbortSignal) => Promise<void>): Promise<void> {
    if (actionDisabled || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setStarting(true);
    onPreparingChange(true);
    setSubmitted(false);
    setMessage('正在核对建议稿与请求…');
    try {
      await operation(controller.signal);
    } catch {
      if (!controller.signal.aborted) {
        setSubmitted(false);
        setMessage('请求未完成。原建议稿和当前稿均保持不变，请重试。');
      }
    } finally {
      if (request.current === controller) request.current = null;
      if (!controller.signal.aborted) {
        setStarting(false);
        onPreparingChange(false);
      }
    }
  }

  const startReview = () =>
    runAction(async (signal) => {
      if (signal.aborted) return;
      setMessage('正在提交语义复审任务。结果是作者审阅线索，不会直接修改作品。');
      setSubmitted(true);
      await props.onStart({
        runType: 'validate',
        sourceCandidateId: candidate.candidateId,
        expectedCandidateHash: candidate.contentHash,
      });
    });

  const startRepair = () =>
    runAction(async (signal) => {
      if (
        !review ||
        !reviewCurrent ||
        !repair ||
        !block ||
        !validRepairRange(block.text, repair.range) ||
        !repair.instruction.trim()
      )
        return;
      const outcome = await props.bridge.candidate.get(
        {
          projectId: candidate.projectId,
          chapterId: candidate.chapterId,
          candidateId: candidate.candidateId,
        },
        { mode: 'replace', signal },
      );
      if (signal.aborted) return;
      if (outcome.state !== 'success') {
        setMessage(
          outcome.state === 'failure'
            ? `无法重新读取建议稿 · ${authorErrorSummary(outcome.error)}`
            : '建议稿核对已取消。',
        );
        return;
      }
      const latest = outcome.data;
      if (
        latest.candidateType === 'skeleton' ||
        latest.status !== 'pending' ||
        latest.completeness !== 'complete' ||
        latest.candidateId !== candidate.candidateId ||
        latest.baseDraftId !== currentDraft.draftId ||
        latest.baseDraftRevision !== currentDraft.revision ||
        latest.contentHash !== candidate.contentHash ||
        latest.semanticReview?.runId !== review.runId ||
        latest.semanticReview.freshness !== 'current' ||
        latest.semanticReview.candidateId !== candidate.candidateId ||
        latest.semanticReview.candidateHash !== candidate.contentHash
      ) {
        setMessage('建议稿或复审依据已变化，请重新复审后再确认返修范围。');
        await props.onRefresh();
        return;
      }
      const latestBlock = latest.blocks.find(
        (item) =>
          item.candidateBlockId === block.candidateBlockId &&
          item.contentHash === block.contentHash,
      );
      if (!latestBlock) {
        setMessage('原文段落已变化，请重新定位。');
        await props.onRefresh();
        return;
      }
      const intent = await candidateRepairIntent(
        latest,
        latestBlock,
        repair.range,
        repair.instruction,
      );
      if (signal.aborted) return;
      setMessage('正在提交局部返修。新结果将作为另一份建议稿保留。');
      setSubmitted(true);
      await props.onStart(intent);
    });

  return (
    <section className="candidate-apply-panel" data-candidate-semantic-review>
      <header>
        <h3>建议稿语义复审</h3>
        <p>核对人物动机、故事事实、因果、伏笔、计划兑现及文风表达。模型意见仅供作者审阅。</p>
      </header>
      {props.relatedCandidate ? (
        <div className="inline-actions">
          <button
            type="button"
            data-related-repair-candidate
            disabled={starting}
            onClick={props.relatedCandidate.open}
          >
            {props.relatedCandidate.label} · {props.relatedCandidate.title}
          </button>
          <span>原稿与新稿分别保存，可切换查看，采用仍由作者决定。</span>
        </div>
      ) : null}
      <div className="inline-actions">
        <label>
          复审与返修连接
          <select
            data-candidate-review-provider
            value={providerId}
            onChange={(event) => props.onProviderChange(event.target.value)}
            disabled={readOnly || busy || starting}
          >
            <option value="">按任务自动选择</option>
            {providers.map((provider) => (
              <option
                value={provider.id}
                key={provider.id}
                disabled={!provider.credentialConfigured}
              >
                {provider.name} · {provider.model}
                {provider.credentialConfigured ? '' : '（连接未配置）'}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="primary-button"
          data-start-candidate-review
          disabled={actionDisabled}
          onClick={() => void startReview()}
        >
          {review ? '重新复审' : '检查建议稿'}
        </button>
        {running ? (
          <button
            type="button"
            data-cancel-candidate-review
            disabled={readOnly || starting || props.cancelPending}
            onClick={() => void props.onCancel()}
          >
            取消{running === 'validate' ? '复审' : '返修'}
          </button>
        ) : null}
      </div>
      {readOnly ? (
        <p>当前作品只读，可查看已有复审，不能启动新任务。</p>
      ) : !eligible ? (
        <p data-candidate-review-unavailable>
          {candidate.status !== 'pending'
            ? '当前建议稿已处理，只能查看历史意见。'
            : candidate.completeness !== 'complete'
              ? '请先补全建议稿。'
              : '当前稿保存序号已变化，请重新生成或选择与当前稿匹配的建议稿。'}
        </p>
      ) : !hasProvider ? (
        <p>请先配置可用的智能连接。</p>
      ) : null}
      <p role="status" data-candidate-review-status>
        {running || submitted
          ? props.generationStatus
          : message || (props.tracked ? props.generationStatus : '')}
      </p>
      {review ? (
        <>
          <p data-candidate-review-freshness>
            {reviewCurrent
              ? `本次发现 ${review.issues.length} 项需要作者核对的意见。`
              : '上次复审依据已失效，仅供回看；请重新复审后再返修。'}
            {reviewCurrent && !review.issues.length ? ' 未报告问题不表示正文完全正确。' : ''}
          </p>
          <ol className="candidate-review-issues" aria-label="复审意见">
            {review.issues.map((issue, index) => (
              <li
                key={`${review.runId}:${index}`}
                data-candidate-review-issue
                data-severity={issue.severity}
              >
                <strong>
                  {issueTypeLabel(issue.type)} ·{' '}
                  {issue.severity === 'info' ? '提示' : authorStatusLabel(issue.severity)}
                </strong>
                <p>模型判断：{issue.rationale}</p>
                {issue.quote ? (
                  <blockquote>{issue.quote}</blockquote>
                ) : (
                  <p>未提供可直接定位的正文原句，需由作者选择范围。</p>
                )}
                <p>返修建议：{issue.suggestion}</p>
                <p>模型估计把握：{Math.round(issue.confidence * 100)}%</p>
                <ReviewEvidence issue={issue} evidence={review.evidence} />
                <button
                  type="button"
                  data-select-review-issue={index}
                  disabled={actionDisabled || !reviewCurrent}
                  onClick={() => selectIssue(issue, index)}
                >
                  定位并选择返修范围
                </button>
              </li>
            ))}
          </ol>
        </>
      ) : (
        <p>尚未复审这份建议稿。局部返修生成的新建议稿也可以在此重新检查。</p>
      )}
      {repair && reviewCurrent ? (
        <div data-candidate-repair-form>
          <h4>确认局部返修</h4>
          {review?.issues[repair.issueIndex] ? (
            <p>选择的问题：{issueTypeLabel(review.issues[repair.issueIndex]!.type)}</p>
          ) : null}
          <label>
            正文段落
            <select
              data-repair-candidate-block
              value={repair.blockId}
              disabled={actionDisabled}
              onChange={(event) =>
                setRepair({ ...repair, blockId: event.target.value, range: null })
              }
            >
              <option value="">请选择段落</option>
              {candidate.blocks.map((item, index) =>
                item.text.trim() ? (
                  <option key={item.candidateBlockId} value={item.candidateBlockId}>
                    段落 {index + 1} · {item.text.slice(0, 48)}
                  </option>
                ) : null,
              )}
            </select>
          </label>
          {block ? (
            <>
              <label>
                在原文中选择需要改写的连续文字
                <textarea
                  data-repair-source-text
                  ref={textArea}
                  value={block.text}
                  readOnly
                  disabled={actionDisabled}
                  rows={5}
                  onSelect={(event) => {
                    const range = {
                      start: event.currentTarget.selectionStart,
                      end: event.currentTarget.selectionEnd,
                    };
                    setRepair({
                      ...repair,
                      range: validRepairRange(block.text, range) ? range : null,
                    });
                  }}
                />
              </label>
              <button
                type="button"
                disabled={actionDisabled}
                onClick={() =>
                  setRepair({ ...repair, range: { start: 0, end: block.text.length } })
                }
              >
                明确选择整段
              </button>
              {validRepairRange(block.text, repair.range) ? (
                <p data-repair-selected-text>
                  改写范围：{block.text.slice(repair.range.start, repair.range.end)}
                </p>
              ) : (
                <p>尚未选择有效文字。不会默认改写整段或整章。</p>
              )}
            </>
          ) : null}
          <label>
            确认或修改返修要求
            <textarea
              data-repair-instruction
              rows={4}
              maxLength={8000}
              disabled={actionDisabled}
              value={repair.instruction}
              onChange={(event) => setRepair({ ...repair, instruction: event.target.value })}
            />
          </label>
          <div className="inline-actions">
            <button
              type="button"
              data-start-targeted-repair
              className="primary-button"
              disabled={
                actionDisabled ||
                !block ||
                !validRepairRange(block.text, repair.range) ||
                !repair.instruction.trim()
              }
              onClick={() => void startRepair()}
            >
              只改写所选范围，生成新建议稿
            </button>
            <button type="button" onClick={() => setRepair(null)} disabled={starting}>
              关闭返修选择
            </button>
          </div>
          <p>原建议稿不会被覆盖。请对新建议稿再次复审，再决定是否采用。</p>
        </div>
      ) : null}
    </section>
  );
}

function ReviewEvidence({
  issue,
  evidence,
}: {
  readonly issue: ReviewIssue;
  readonly evidence: CandidateSemanticReview['evidence'];
}) {
  const ids = [
    ...new Set([...issue.currentEvidenceIds, ...issue.conflictEvidenceIds, ...issue.evidenceIds]),
  ];
  if (!ids.length) return <p>没有可独立核对的故事依据，请谨慎判断。</p>;
  return (
    <details data-candidate-review-evidence>
      <summary>可核对的故事依据（{ids.length}）</summary>
      <ul>
        {ids.map((id) => {
          const source = evidence.find((entry) => entry.evidenceId === id);
          return (
            <li key={id}>
              <strong>
                {issue.conflictEvidenceIds.includes(id)
                  ? '冲突依据'
                  : issue.currentEvidenceIds.includes(id)
                    ? '当前依据'
                    : '引用依据'}
                ：{source?.label ?? '已记录来源'}
              </strong>
              {source?.excerpt ? (
                <blockquote>{source.excerpt}</blockquote>
              ) : (
                <p>暂无原文摘录，请根据来源进一步核实。</p>
              )}
              <details>
                <summary>来源标识</summary>
                <p>{id}</p>
              </details>
            </li>
          );
        })}
      </ul>
    </details>
  );
}
