import { SemanticMemoryPanel } from './semantic-memory-panel.js';
import { memoryIntentKey, type MemoryRecallSelection } from '@worldforge/contracts';
import { useState, useSyncExternalStore } from 'react';
import type {
  GenerationIntent,
  ProviderSummary,
  ResearchReference,
  StoryKnowledgeProjection,
} from '@worldforge/contracts';
import type { RendererBridgeAdapter } from '../../bridge/renderer-bridge-adapter.js';
import { authorErrorSummary } from '../../presentation/author-error-message.js';

import {
  researchSelectionSnapshot,
  subscribeResearchSelection,
} from '../../bridge/research-reference-selection.js';
import { ChapterResearch } from './chapter-research.js';

export interface PreviewScope {
  readonly bridge: RendererBridgeAdapter;
  readonly projectId: string;
  readonly chapterId: string;
  readonly revision: number;
}
type Props = PreviewScope & {
  readonly providers: readonly ProviderSummary[];
  readonly readOnly?: boolean | undefined;
  readonly providerId: string;
  readonly intent: Extract<GenerationIntent, { runType: 'chapter' }>;
  readonly onMemoryRecallSelectionChange?:
    ((value: MemoryRecallSelection | undefined) => void) | undefined;
  readonly onAddNote: (note: string) => void;
};
type Assist = Extract<StoryKnowledgeProjection, { view: 'chapter_assist' }>;
const timing = { historical: '前文', current: '当前', snapshot: '前章快照', upcoming: '后续规划' };
export function ChapterContextPreview(props: Props) {
  const { projectId, chapterId, revision, providerId, intent, providers } = props;
  return (
    <Preview
      key={JSON.stringify([
        projectId,
        chapterId,
        revision,
        providerId,
        memoryIntentKey(intent),
        providers.map((p) => [p.id, p.model, p.options]),
      ])}
      {...props}
    />
  );
}

function Preview({
  bridge,
  projectId,
  chapterId,
  revision,
  providers,
  providerId,
  intent,
  onAddNote,
  onMemoryRecallSelectionChange,
  readOnly,
}: Props) {
  const references = useSyncExternalStore(
    subscribeResearchSelection,
    () => researchSelectionSnapshot(projectId),
    () => researchSelectionSnapshot(projectId),
  );
  const [loaded, setData] = useState<{
    projection: Assist;
    references: readonly ResearchReference[];
  } | null>(null);
  const data = loaded?.references === references ? loaded.projection : null;
  const selectionChanged = loaded !== null && loaded.references !== references;
  const [status, setStatus] = useState('');
  const [pending, setPending] = useState(false);
  const [note, setNote] = useState('');
  const load = async () => {
    setData(null);
    setStatus('正在读取已保存资料…');
    setPending(true);
    try {
      let selected = providerId;
      if (!selected && providers.length) {
        const route = await bridge.longformAi.resolveTaskRoute(
          {
            projectId,
            taskType: 'chapter',
            candidates: providers.map(({ id, model, credentialConfigured }) => ({
              providerId: id,
              model,
              credentialConfigured,
            })),
          },
          {
            mode: 'share',
            laneKey: 'context-route:' + projectId,
            requestKey: 'context-route:' + projectId,
          },
        );
        if (route.state === 'success') selected = route.data.providerId;
      }
      const provider = providers.find((item) => item.id === selected);
      const capacity =
        provider?.protocol === 'custom' ? undefined : provider?.options.contextWindowTokens;
      const result = await bridge.storyKnowledge.project(
        {
          view: 'chapter_assist',
          projectId,
          chapterId,
          limit: 20,
          preview: {
            intent,
            capacity,
            ...(references.length ? { researchReferences: [...references] } : {}),
          },
        },
        { mode: 'replace', laneKey: 'context-preview:' + projectId },
      );
      if (
        result.state !== 'success' ||
        result.data.view !== 'chapter_assist' ||
        !result.data.context
      ) {
        setStatus(
          result.state === 'failure'
            ? authorErrorSummary(result.error)
            : '预览已失效，请重新读取。',
        );
        return;
      }
      setData({ projection: result.data, references });
      setStatus(
        [
          provider?.model || '离线预览',
          capacity ? '按连接容量估算' : '按默认容量估算',
          '已保存稿第 ' + revision + ' 版',
        ].join(' · '),
      );
    } catch {
      setStatus('无法读取资料，请检查章节目标、所选来源和连接容量。');
    } finally {
      setPending(false);
    }
  };
  return (
    <div className="context-preview" data-context-preview>
      {intent.memoryRecallSelection ? (
        <p>
          本次已选{intent.memoryRecallSelection.evidenceIds.length}条前文引用{' '}
          <button type="button" onClick={() => onMemoryRecallSelectionChange?.(undefined)}>
            移除引用
          </button>
        </p>
      ) : null}
      <SemanticMemoryPanel
        bridge={bridge}
        projectId={projectId}
        chapterId={chapterId}
        providers={providers}
        providerId={providerId}
        intent={intent}
        onSelect={onMemoryRecallSelectionChange}
        readOnly={readOnly}
      />
      <p>仅在本机预览本次新生成的资料。发送时会按最新保存内容重新计算，续写另含上次的部分结果。</p>
      <ChapterResearch bridge={bridge} projectId={projectId} chapterId={chapterId} />
      <details>
        <summary>为倒叙或伏笔补充后文摘录</summary>
        <p>仅加入你选摘的文字。加入后可在下方风格补充中修改或删除。</p>
        <textarea
          aria-label="手动摘录后文"
          maxLength={1800}
          value={note}
          onChange={(event) => setNote(event.currentTarget.value)}
        />
        <button
          type="button"
          disabled={
            !note.trim() || (intent.styleInstructions[0]?.length ?? 0) + note.length + 40 > 2000
          }
          onClick={() => onAddNote('作者指定后文，仅供布局，角色此时未必知情。' + note.trim())}
        >
          加入本次指令
        </button>
      </details>
      <button type="button" disabled={pending} onClick={() => void load()}>
        {data ? '重新核对资料' : '预览将引用的资料'}
      </button>
      <p role="status">{selectionChanged ? '所选素材已改变，请重新预览。' : status}</p>
      {data?.context ? (
        <Evidence value={data.context} title={data.chapterTitle} intent={intent} />
      ) : null}
    </div>
  );
}
function Evidence({
  value,
  title,
  intent,
}: {
  readonly value: NonNullable<Assist['context']>;
  readonly title: string;
  readonly intent: Props['intent'];
}) {
  const { constraints, chapters } = value;
  const names = new Map(chapters.map((chapter) => [chapter.id, chapter.label]));
  const sources = Object.values(constraints.sections).flat();
  const planned = sources.filter((source) => source.temporalStatus === 'upcoming');
  const budget = constraints.budget.usableTokens;
  const used = constraints.estimatedTokens;
  const remaining = budget - used;
  const nearLimit = used >= budget * 0.9;
  return (
    <section data-context-evidence>
      <strong>
        {title} · {sources.length} 条资料 · 后续规划 {planned.length} 条
      </strong>
      <div className="context-budget" data-near-limit={nearLimit}>
        <div className="context-budget__heading">
          <strong>故事资料预计用量</strong>
          <span>
            {used} / {budget} 词元
          </span>
        </div>
        <meter
          aria-label="故事资料预计用量"
          aria-valuetext={`预计使用 ${used} / ${budget} 词元`}
          min={0}
          max={budget}
          value={Math.min(used, budget)}
        />
        <div className="context-budget__heading">
          <span>{remaining < 0 ? `超出 ${-remaining}` : `剩余 ${remaining}`} 词元</span>
          <span>
            移除 {constraints.trimLog.length} 条 · 冲突 {constraints.conflicts.length} 项
          </span>
        </div>
        {nearLimit ? <p>资料接近或超出本次预算，建议核对下方来源。</p> : null}
      </div>
      {planned.length ? <p role="alert">后续规划仅供布局，请检查人物在本章是否已经知情。</p> : null}
      {value.researchMessage ? (
        <details data-preview-research>
          <summary>本次发送的素材</summary>
          <p>素材将作为独立参考附加，未计入上方故事资料估算。</p>
          <pre>{value.researchMessage}</pre>
        </details>
      ) : null}
      <details>
        <summary>完整创作来源与指令 · 目标 {intent.targetCharacters} 字</summary>
        <pre>{value.source}</pre>
        {intent.styleInstructions.map((line) => (
          <p key={line}>{line}</p>
        ))}
      </details>
      {sources.map((source) => (
        <details key={source.id}>
          <summary>
            {timing[source.temporalStatus]} · {source.label}{' '}
            {source.chapterId ? names.get(source.chapterId) : ''} · {source.priority} ·{' '}
            {source.estimatedTokens} 词元
          </summary>
          {source.sourceType.endsWith('_digest') ? (
            <p>
              {chapters
                .filter(
                  (chapter) =>
                    chapter.finalVersionId && source.content.includes(chapter.finalVersionId),
                )
                .map((chapter) => chapter.label)
                .join('、')}
            </p>
          ) : null}
          <pre>{source.content}</pre>
          <small>
            来源 {source.sourceId}{' '}
            {source.sourceVersionId ? ' · 版本 ' + source.sourceVersionId : ''}
          </small>
        </details>
      ))}
      {constraints.conflicts.map((item) => (
        <p key={item.semanticKey}>
          待核对 · {item.semanticKey} · {item.sourceIds.join('、')}
        </p>
      ))}
      {constraints.trimLog.length ? (
        <details>
          <summary>未发送的资料</summary>
          {constraints.trimLog.map((item) => (
            <p key={item.sourceId}>
              {item.priority} · {item.sourceId} · {item.estimatedTokens} 词元
            </p>
          ))}
        </details>
      ) : null}
    </section>
  );
}
