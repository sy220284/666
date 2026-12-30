import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';

import type { CandidateSemanticReview, ProseCandidateDocument } from '@worldforge/contracts';
import type { createElement as createReactElement, ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RendererBridgeAdapter } from '../../apps/desktop/renderer/src/bridge/renderer-bridge-adapter.js';
import {
  CandidateSemanticReviewPanel,
  candidateRepairIntent,
  validRepairRange,
  type CandidateSemanticReviewProps,
} from '../../apps/desktop/renderer/src/features/writing/candidate-semantic-review.js';
import { contractInput } from '../testkit/strict-test-doubles.js';

const rendererRequire = createRequire(
  new URL('../../apps/desktop/renderer/package.json', import.meta.url),
);
const { createElement } = rendererRequire('react') as {
  readonly createElement: typeof createReactElement;
};
interface TestInstance {
  readonly props: Record<string, unknown>;
  readonly children: readonly (TestInstance | string)[];
  findAll(predicate: (node: TestInstance) => boolean): TestInstance[];
}
interface TestRenderer {
  readonly root: TestInstance;
  update(element: ReactElement): void;
  unmount(): void;
}
const { act, create } = rendererRequire('react-test-renderer') as {
  readonly act: (callback: () => void | Promise<void>) => Promise<void>;
  readonly create: (element: ReactElement) => TestRenderer;
};
const activeRenderers: TestRenderer[] = [];
afterEach(async () => {
  await act(async () => {
    activeRenderers.splice(0).forEach((renderer) => renderer.unmount());
  });
});

const source = '她记得这枚玉佩🙂，却认错了来人。';
const quote = '认错了来人';
const quoteStart = source.indexOf(quote);
const review: CandidateSemanticReview = {
  runId: '00000000-0000-4000-8000-000000000011',
  candidateId: '00000000-0000-4000-8000-000000000012',
  candidateHash: 'a'.repeat(64),
  freshness: 'current',
  reviewedAt: '2026-12-30T00:00:00.000Z',
  evidence: [
    { evidenceId: 'plan-1', label: '第三章骨架：相认', excerpt: '主角识别了真正的守灯人。' },
  ],
  issues: [
    {
      type: 'semantic.causal_gap',
      severity: 'high',
      candidateBlockId: '00000000-0000-4000-8000-000000000013',
      quote,
      rangeHint: { start: quoteStart, end: quoteStart + quote.length },
      rationale: '既定条件已使人物获得身份信息。',
      suggestion: '写明人物识别身份的原因。',
      confidence: 0.8,
      evidenceIds: ['plan-1'],
      currentEvidenceIds: [],
      conflictEvidenceIds: ['plan-1'],
    },
    {
      type: 'semantic.intent_omission',
      severity: 'medium',
      rangeHint: null,
      rationale: '尚未写出计划中要求的道别。',
      suggestion: '补上道别动作。',
      confidence: 0.8,
      evidenceIds: ['plan-1'],
      currentEvidenceIds: ['plan-1'],
      conflictEvidenceIds: [],
    },
  ],
};
const candidate = contractInput<ProseCandidateDocument>({
  candidateId: review.candidateId,
  candidateType: 'full',
  completeness: 'complete',
  status: 'pending',
  contentHash: review.candidateHash,
  chapterId: 'chapter-a',
  projectId: 'project-a',
  baseDraftId: 'draft-a',
  baseDraftRevision: 7,
  semanticReview: review,
  blocks: [
    {
      candidateBlockId: review.issues[0]!.candidateBlockId,
      text: source,
      contentHash: 'b'.repeat(64),
    },
  ],
});

function success<Data>(data: Data) {
  return { state: 'success' as const, data };
}
function fixture(overrides: Partial<CandidateSemanticReviewProps> = {}) {
  const get = vi.fn(async () => success(candidate));
  return {
    candidate,
    currentDraft: { draftId: 'draft-a', revision: 7 },
    bridge: contractInput<RendererBridgeAdapter>({ candidate: { get } }),
    providers: [
      contractInput({ id: 'local', name: '本地模型', model: 'writer', credentialConfigured: true }),
    ],
    providerId: '',
    readOnly: false,
    busy: false,
    running: null,
    tracked: false,
    generationStatus: '',
    onProviderChange: vi.fn(),
    onPreparingChange: vi.fn(),
    onStart: vi.fn(async () => undefined),
    onCancel: vi.fn(async () => undefined),
    onRefresh: vi.fn(async () => undefined),
    get,
    ...overrides,
  } satisfies CandidateSemanticReviewProps & { get: typeof get };
}
async function render(props: CandidateSemanticReviewProps) {
  let renderer!: TestRenderer;
  await act(async () => {
    renderer = create(createElement(CandidateSemanticReviewPanel, props));
  });
  activeRenderers.push(renderer);
  return renderer;
}
function node(root: TestInstance, key: string, value?: unknown): TestInstance {
  const result = root.findAll((entry) =>
    value === undefined ? entry.props[key] !== undefined : entry.props[key] === value,
  )[0];
  if (!result) throw new Error(`Missing ${key}`);
  return result;
}
function markupText(instance: TestInstance): string {
  return instance.children
    .map((child) => (typeof child === 'string' ? child : markupText(child)))
    .join('');
}
async function invoke(instance: TestInstance, name: string, argument?: unknown) {
  await act(async () => {
    (instance.props[name] as (event?: unknown) => void)(argument);
  });
}

describe('建议稿语义复审和局部返修作者入口', () => {
  it('运行真实候选复审意图并展示可核对的计划原文，保留模型判断', async () => {
    const props = fixture();
    const renderer = await render(props);
    expect(markupText(renderer.root)).toContain('第三章骨架：相认');
    expect(markupText(renderer.root)).toContain('主角识别了真正的守灯人。');
    expect(markupText(renderer.root)).toContain(quote);
    await invoke(node(renderer.root, 'data-candidate-review-provider'), 'onChange', {
      target: { value: 'local' },
    });
    expect(props.onProviderChange).toHaveBeenCalledWith('local');
    await invoke(node(renderer.root, 'data-start-candidate-review'), 'onClick');
    expect(props.onStart).toHaveBeenCalledWith({
      runType: 'validate',
      sourceCandidateId: candidate.candidateId,
      expectedCandidateHash: candidate.contentHash,
    });
    expect(props.get).not.toHaveBeenCalled();
  });

  it('只按作者确认的连续字符提交新建议稿请求，绑定候选和段落哈希', async () => {
    const props = fixture();
    const renderer = await render(props);
    await invoke(node(renderer.root, 'data-select-review-issue', 0), 'onClick');
    expect(markupText(node(renderer.root, 'data-repair-selected-text'))).toContain(quote);
    await invoke(node(renderer.root, 'data-repair-instruction'), 'onChange', {
      target: { value: '保留动机，补充相认原因。' },
    });
    await invoke(node(renderer.root, 'data-start-targeted-repair'), 'onClick');
    await vi.waitFor(() => expect(props.onStart).toHaveBeenCalledOnce());
    expect(props.get).toHaveBeenCalledWith(
      { projectId: 'project-a', chapterId: 'chapter-a', candidateId: candidate.candidateId },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(props.onStart).toHaveBeenCalledWith({
      runType: 'rewrite',
      scope: {
        scopeType: 'candidate_selection',
        anchor: {
          candidateId: candidate.candidateId,
          expectedCandidateHash: candidate.contentHash,
          candidateBlockId: candidate.blocks[0]!.candidateBlockId,
          expectedBlockHash: candidate.blocks[0]!.contentHash,
          selectionStart: quoteStart,
          selectionEnd: quoteStart + quote.length,
          selectedTextHash: createHash('sha256').update(quote).digest('hex'),
        },
      },
      instruction: '保留动机，补充相认原因。',
      targetLanguage: 'zh-CN',
    });
  });

  it('无正文锚点的遗漏意见不会默认扩大为全文改写，手工选择后才可提交', async () => {
    const props = fixture();
    const renderer = await render(props);
    await invoke(node(renderer.root, 'data-select-review-issue', 1), 'onClick');
    expect(node(renderer.root, 'data-start-targeted-repair').props.disabled).toBe(true);
    await invoke(node(renderer.root, 'data-repair-candidate-block'), 'onChange', {
      target: { value: candidate.blocks[0]!.candidateBlockId },
    });
    expect(node(renderer.root, 'data-start-targeted-repair').props.disabled).toBe(true);
    expect(props.onStart).not.toHaveBeenCalled();
    await invoke(node(renderer.root, 'data-repair-source-text'), 'onSelect', {
      currentTarget: { selectionStart: 0, selectionEnd: 4 },
    });
    expect(node(renderer.root, 'data-start-targeted-repair').props.disabled).toBe(false);
  });

  it('复审在作者点击返修后失效需重新读取，不向模型发送改写', async () => {
    const get = vi.fn(async () =>
      success({ ...candidate, semanticReview: { ...review, freshness: 'stale' as const } }),
    );
    const props = fixture({ bridge: contractInput<RendererBridgeAdapter>({ candidate: { get } }) });
    const renderer = await render(props);
    await invoke(node(renderer.root, 'data-select-review-issue', 0), 'onClick');
    await invoke(node(renderer.root, 'data-start-targeted-repair'), 'onClick');
    expect(props.onStart).not.toHaveBeenCalled();
    expect(props.onRefresh).toHaveBeenCalledOnce();
    expect(markupText(renderer.root)).toContain('建议稿或复审依据已变化');
  });

  it('过期、只读、未配置连接或运行中均限制操作，并允许取消本次运行', async () => {
    const staleProps = fixture({ currentDraft: { draftId: 'draft-a', revision: 8 } });
    const renderer = await render(staleProps);
    expect(node(renderer.root, 'data-start-candidate-review').props.disabled).toBe(true);
    expect(node(renderer.root, 'data-select-review-issue', 0).props.disabled).toBe(true);
    await act(async () =>
      renderer.update(createElement(CandidateSemanticReviewPanel, fixture({ readOnly: true }))),
    );
    expect(node(renderer.root, 'data-start-candidate-review').props.disabled).toBe(true);
    const running = fixture({ busy: true, running: 'validate', generationStatus: '准备上下文' });
    await act(async () => renderer.update(createElement(CandidateSemanticReviewPanel, running)));
    expect(node(renderer.root, 'data-start-candidate-review').props.disabled).toBe(true);
    expect(markupText(renderer.root)).toContain('准备上下文');
    await invoke(node(renderer.root, 'data-cancel-candidate-review'), 'onClick');
    expect(running.onCancel).toHaveBeenCalledOnce();
  });

  it('作者在返修前置核对期间切换稿件时取消旧请求，不启动旧稿返修', async () => {
    let finish!: (result: ReturnType<typeof success<ProseCandidateDocument>>) => void;
    const response = new Promise<ReturnType<typeof success<ProseCandidateDocument>>>((resolve) => {
      finish = resolve;
    });
    const get = vi.fn((_input: unknown, options: { signal: AbortSignal }) => {
      void options;
      return response;
    });
    const props = fixture({ bridge: contractInput<RendererBridgeAdapter>({ candidate: { get } }) });
    const renderer = await render(props);
    await invoke(node(renderer.root, 'data-select-review-issue', 0), 'onClick');
    await invoke(node(renderer.root, 'data-start-targeted-repair'), 'onClick');
    expect(get).toHaveBeenCalledOnce();
    const call = get.mock.calls[0]!;
    expect(call[1].signal.aborted).toBe(false);
    await act(async () => renderer.unmount());
    activeRenderers.splice(activeRenderers.indexOf(renderer), 1);
    expect(call[1].signal.aborted).toBe(true);
    await act(async () => {
      finish(success(candidate));
    });
    expect(props.onStart).not.toHaveBeenCalled();
  });

  it('新建议稿的复审只绑定新身份并允许返回原稿', async () => {
    const open = vi.fn();
    const newCandidate = {
      ...candidate,
      semanticReview: undefined,
      candidateId: '00000000-0000-4000-8000-000000000099',
      contentHash: 'c'.repeat(64),
    };
    const props = fixture({
      candidate: newCandidate,
      relatedCandidate: { title: '原建议稿', label: '查看返修前的原建议稿', open },
    });
    const renderer = await render(props);
    expect(markupText(renderer.root)).toContain('尚未复审这份建议稿');
    await invoke(node(renderer.root, 'data-related-repair-candidate'), 'onClick');
    expect(open).toHaveBeenCalledOnce();
    await invoke(node(renderer.root, 'data-start-candidate-review'), 'onClick');
    expect(props.onStart).toHaveBeenCalledWith({
      runType: 'validate',
      sourceCandidateId: newCandidate.candidateId,
      expectedCandidateHash: newCandidate.contentHash,
    });
  });

  it('不切断 UTF-16 代理字符或接受空选择', async () => {
    const emoji = source.indexOf('🙂');
    expect(validRepairRange(source, { start: emoji, end: emoji + 1 })).toBe(false);
    expect(validRepairRange(source, { start: emoji, end: emoji + 2 })).toBe(true);
    await expect(
      candidateRepairIntent(candidate, candidate.blocks[0]!, { start: 0, end: 0 }, '改写'),
    ).rejects.toThrow('Invalid candidate repair selection');
  });
});
