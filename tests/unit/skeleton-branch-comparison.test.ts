import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';

import { SkeletonCandidateDocumentSchema, type CandidateDocument } from '@worldforge/contracts';
import type { createElement as createReactElement, ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';

import type { RendererBridgeAdapter } from '../../apps/desktop/renderer/src/bridge/renderer-bridge-adapter.js';
import { SkeletonBranchComparison } from '../../apps/desktop/renderer/src/features/writing/skeleton-branch-comparison.js';
import { contractInput } from '../testkit/strict-test-doubles.js';

const rendererRequire = createRequire(
  new URL('../../apps/desktop/renderer/package.json', import.meta.url),
);
const { createElement } = rendererRequire('react') as {
  readonly createElement: typeof createReactElement;
};
interface Instance {
  readonly props: Record<string, unknown>;
  readonly children: readonly (Instance | string)[];
  findAll(predicate: (instance: Instance) => boolean): Instance[];
}
interface Renderer {
  readonly root: Instance;
  update(element: ReactElement): void;
  unmount(): void;
}
const { act, create } = rendererRequire('react-test-renderer') as {
  readonly act: (callback: () => void | Promise<void>) => Promise<void>;
  readonly create: (element: ReactElement) => Renderer;
};

function textContent(node: Instance): string {
  return node.children
    .map((child) => (typeof child === 'string' ? child : textContent(child)))
    .join('');
}

function branch(projectId: string, chapterId: string, runId: string, choice: string) {
  return SkeletonCandidateDocumentSchema.parse({
    candidateId: randomUUID(),
    projectId,
    chapterId,
    generationRunId: runId,
    baseDraftId: randomUUID(),
    baseDraftRevision: 1,
    candidateType: 'skeleton',
    completeness: 'complete',
    status: 'pending',
    title: choice,
    sourceVersionId: null,
    contentHash: 'a'.repeat(64),
    blockCount: 0,
    createdAt: '2026-12-30T00:00:00.000Z',
    resolvedAt: null,
    skeletonRevisionId: randomUUID(),
    skeletonRevision: 1,
    payloadSchemaVersion: 2,
    payloadHash: 'b'.repeat(64),
    sourceState: 'current',
    parentSkeletonRevisionId: null,
    editedBy: 'ai',
    structuredPayload: {
      tendency: '悬疑',
      endingHook: '城中号角响起',
      risks: ['不可提前揭示身份'],
      beats: [
        {
          beatId: 'route',
          order: 1,
          event: choice,
          cause: '城门关闭',
          consequence: '争取时间',
          characterIntentions: [{ characterId: 'hero', intention: '隐藏真实身份' }],
          informationReleased: ['城门规则'],
        },
      ],
      branchAnalysis: {
        distinctChoice: choice,
        prerequisites: [
          {
            condition: '取得通行条件',
            state: 'requires_setup',
            evidenceIds: [],
            setupBeatIds: ['route'],
          },
        ],
        foreshadowing: [
          {
            subject: '目击证人身份',
            decision: 'preserve_secret',
            timing: '本章仍隐藏',
            evidenceIds: [],
            beatIds: ['route'],
          },
        ],
        contradictions: [
          {
            concern: '冒险会暴露身份',
            mitigation: '借助同伴掩护',
            evidenceIds: [],
            beatIds: ['route'],
          },
        ],
        projectedConsequences: ['引出新的对手'],
        nextGoal: '调查号角',
        readerExpectation: '谁是号角发送者',
        tradeoff: '等待安全但会失去时间',
      },
    },
  });
}

describe('剧情路线对照界面', () => {
  it('loads only current batch revisions, compares the actual fields and selects without adoption', async () => {
    const projectId = randomUUID();
    const chapterId = randomUUID();
    const runId = randomUUID();
    const first = branch(projectId, chapterId, runId, '等待通行证');
    const second = branch(projectId, chapterId, runId, '寻求卫士帮助');
    const previous = branch(projectId, chapterId, randomUUID(), '历史路线');
    const get = vi.fn(async (input: { candidateId: string }) => ({
      state: 'success',
      data: [first, second, previous].find(
        (document) => document.candidateId === input.candidateId,
      )!,
    }));
    const choose = vi.fn();
    const bridge = contractInput<RendererBridgeAdapter>({ candidate: { get } });
    const candidates = [first, second, previous];
    const props = {
      bridge,
      projectId,
      chapterId,
      candidates,
      selected: first as CandidateDocument,
      onChoose: choose,
    };
    let renderer!: Renderer;
    try {
      await act(async () => {
        renderer = create(createElement(SkeletonBranchComparison, props));
      });
      expect(get.mock.calls.map(([input]) => input.candidateId)).toEqual([
        first.candidateId,
        second.candidateId,
      ]);
      const text = textContent(renderer.root);
      for (const value of [
        '等待通行证',
        '寻求卫士帮助',
        '取得通行条件',
        '本章仍隐藏',
        '借助同伴掩护',
        '调查号角',
        '谁是号角发送者',
        '等待安全但会失去时间',
        '隐藏真实身份',
      ]) {
        expect(text).toContain(value);
      }
      expect(text).not.toContain('历史路线');
      const secondButton = renderer.root.findAll(
        (node) => node.props['data-skeleton-branch-select'] === second.candidateId,
      )[0]!;
      await act(async () => {
        (secondButton.props.onClick as () => void)();
      });
      expect(choose).toHaveBeenCalledWith(second.candidateId);
      expect(get).toHaveBeenCalledTimes(2);

      // A returned document from a superseded revision must not populate the comparison.
      const updated = { ...first, skeletonRevisionId: randomUUID(), skeletonRevision: 2 };
      await act(async () => {
        renderer.update(
          createElement(SkeletonBranchComparison, {
            ...props,
            candidates: [updated, second, previous],
            selected: updated,
          }),
        );
      });
      expect(textContent(renderer.root)).toContain('1 个方案未能按当前修订读取');
      expect(
        renderer.root.findAll((node) => node.props['data-skeleton-branch'] === first.candidateId),
      ).toHaveLength(0);
    } finally {
      if (renderer) await act(async () => renderer.unmount());
    }
  });
});
