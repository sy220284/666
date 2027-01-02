import { conflict, presets } from './study-guides.js';
import { useState } from 'react';
import type { StudyAction, StudyItem, StudyMethod } from '@worldforge/contracts';
import { runIdeaCapsuleOperation } from '../../bridge/idea-capsule-client.js';
export const emptyMethod: StudyMethod = {
  kind: 'method',
  category: '叙事',
  mechanism: '',
  genre: '',
  conditions: '',
  steps: '',
  risks: '',
  variants: '',
  rating: '',
  stages: [],
  origin: null,
  approved: false,
  evidence: '',
};
export const refOf = (item: StudyItem) => ({ id: item.id, revision: item.revision });
export type MethodDraft = {
  item: StudyItem | null;
  title: string;
  commercial: boolean;
  method: StudyMethod;
};
const labels = {
  category: '分类',
  mechanism: '作用机制',
  genre: '适用题材',
  conditions: '成立条件',
  steps: '实施步骤',
  risks: '失败情形',
  variants: '原创变体或选题',
  rating: '个人评价',
  evidence: '参考作品与证据',
};
const stages = { skeleton: '大纲', chapter: '正文', validate: '审稿' };
function TopicReview({ method }: { method: StudyMethod }) {
  const questions = [
    [method.evidence, '哪些样本支持这个判断'],
    [method.conditions, '为谁写，读者为什么愿意读'],
    [method.mechanism, '开篇给出什么承诺'],
    [method.variants, '主角的选择和代价有何不同'],
    [method.steps, '首个目标达成后如何继续推进'],
    [method.risks, '哪些条件会使卖点失效'],
  ] as const;
  const missing = questions.filter(([answer]) => !answer.trim());
  return (
    <p>
      开书前核对 ·{' '}
      {missing.length
        ? missing.map(([, question]) => question + '？').join(' ')
        : '已填写六项，请核对市场依据和原创性。'}
      {method.mechanism.trim() &&
        method.mechanism.trim() === method.variants.trim() &&
        '原创变体与核心卖点相同，请说明具体差异。'}
    </p>
  );
}
export function StudyMethods({
  items,
  initial: draft,
  change: set,
  reset,
  projectId,
  web,
  run,
  edit,
  notice,
}: {
  items: StudyItem[];
  initial: MethodDraft;
  change: (d: MethodDraft) => void;
  reset: (d: MethodDraft) => void;
  projectId: string;
  web: boolean;
  run: (action: StudyAction) => Promise<boolean>;
  edit: (draft: MethodDraft) => void;
  notice: (s: string) => void;
}) {
  const [query, filter] = useState('');

  const { method: m, item, title, commercial } = draft;
  function patch(p: Partial<StudyMethod>) {
    set({ ...draft, method: { ...m, ...p, approved: false } });
  }
  async function save(approved: boolean) {
    if (approved && conflict(items, title, m, item?.id)) {
      notice('同名方法已有相同用途，请先停用旧方法或修改名称。');
      return;
    }
    if (
      !m.mechanism.trim() ||
      !title.trim() ||
      !m.category.trim() ||
      (approved && !m.stages.length)
    ) {
      notice('请填写名称、分类和机制，启用前请勾选用途。');
      return;
    }
    if (
      await run({
        type: 'method',
        item: item ? refOf(item) : null,
        title,
        commercial,
        method: { ...m, approved },
      })
    )
      reset({ item: null, method: emptyMethod, title: '', commercial: false });
  }
  async function idea() {
    const result = await runIdeaCapsuleOperation({
      operation: 'idea.create',
      input: {
        projectId,
        ideaKind: 'new_book',
        title,
        summary: m.mechanism,
        content: [m.mechanism, m.conditions, m.steps, m.variants, m.risks]
          .filter(Boolean)
          .join('\n'),
        depthLevel: 'expand',
        divergenceLevel: 'different',
        sourceContext: {
          scopeType: 'project',
          scopeId: projectId,
          chapterId: null,
          label: '作者确认的原创选题',
        },
      },
    });
    notice(
      result.state === 'success'
        ? '已保存为新书灵感，可在灵感中预览转换为作品简报或情节点。'
        : '未保存，请检查灵感或重试。',
    );
  }
  return (
    <div className="study-columns">
      <section>
        <h3>个人方法库</h3>
        <input
          aria-label="筛选方法"
          value={query}
          placeholder="按名称、分类或题材筛选"
          onChange={(e) => filter(e.target.value)}
        />
        <details>
          <summary>内置方法 · 选用后编辑</summary>
          {presets
            .filter(([cat]) => web || cat !== '网文')
            .map(([category, name, mechanism, conditions, risks]) => (
              <button
                key={name}
                onClick={() =>
                  edit({
                    title: name,
                    commercial: category === '网文',
                    item: null,
                    method: { ...emptyMethod, category, mechanism, conditions, risks },
                  })
                }
              >
                {name}
              </button>
            ))}
        </details>
        {web && (
          <details>
            <summary>选题对照</summary>
            <p>
              从扫榜样本构思或将分类设为“原创选题”。比较后，在右侧填写原创变体，再确认转成新书灵感。
            </p>
            {items.map(
              (i) =>
                i.payload.kind === 'method' &&
                i.payload.category === '原创选题' && (
                  <article key={i.id}>
                    <strong>{i.title}</strong>
                    <p>市场依据 · {i.payload.evidence}</p>
                    <p>读者与切入点 · {i.payload.conditions}</p>
                    <TopicReview method={i.payload} />
                    <p>
                      卖点 · {i.payload.mechanism} · 差异 · {i.payload.variants}
                    </p>
                    <p>
                      长期推进 · {i.payload.steps} · 风险 · {i.payload.risks}
                    </p>
                  </article>
                ),
            )}
          </details>
        )}
        <button
          onClick={() => edit({ item: null, method: emptyMethod, title: '', commercial: false })}
        >
          新建方法
        </button>
        {items.map(
          (i) =>
            i.payload.kind === 'method' &&
            (i.title + i.payload.category + i.payload.genre).includes(query) && (
              <p key={i.id}>
                <button
                  onClick={() =>
                    edit({
                      item: i,
                      method: i.payload as StudyMethod,
                      title: i.title,
                      commercial: i.commercial,
                    })
                  }
                >
                  {i.title} · {i.payload.approved ? '已启用' : '未启用'}
                  {i.commercial ? ' · 网文' : ''}
                </button>
              </p>
            ),
        )}
      </section>
      <section>
        <h3>提炼方法与原创选题</h3>
        {m.history?.map((h) => (
          <button
            key={h.updatedAt}
            onClick={() =>
              set({
                ...draft,
                title: h.title,
                method: { ...h.card, approved: false, origin: m.origin },
              })
            }
          >
            加载旧版草稿 · {h.title} · {h.updatedAt}
          </button>
        ))}
        {m.category === '原创选题' && (
          <p>
            用作用机制记录核心卖点，成立条件说明目标读者与切入点，实施步骤写阶段目标和长线动力。证据与评价不会写入灵感。
          </p>
        )}
        {m.category === '原创选题' && <TopicReview method={m} />}
        <p>
          先移除原作专名、原句和具体情节。启用后，所选用途会参考机制、题材、条件、步骤、风险和变体。评价与证据留在本机。
        </p>
        <label>
          名称
          <input
            value={title}
            maxLength={240}
            onChange={(e) => set({ ...draft, title: e.target.value })}
          />
        </label>
        {(Object.keys(labels) as (keyof typeof labels)[]).map((k) => (
          <label key={k}>
            {labels[k]}
            <textarea
              rows={2}
              maxLength={k === 'category' || k === 'mechanism' ? 240 : 600}
              value={m[k]}
              onChange={(e) => patch({ [k]: e.target.value })}
            />
          </label>
        ))}
        {web && (
          <label>
            <input
              type="checkbox"
              checked={commercial}
              disabled={Boolean(item?.commercial || m.origin)}
              onChange={(e) => set({ ...draft, commercial: e.target.checked })}
            />
            仅网文模式
          </label>
        )}
        <div className="button-row">
          {(Object.keys(stages) as (keyof typeof stages)[]).map((k) => (
            <label key={k}>
              <input
                type="checkbox"
                checked={m.stages.includes(k)}
                onChange={(e) =>
                  patch({
                    stages: e.target.checked ? [...m.stages, k] : m.stages.filter((v) => v !== k),
                  })
                }
              />
              {stages[k]}
            </label>
          ))}
        </div>
        <div className="button-row">
          <button onClick={() => void save(false)}>保存并停用</button>
          <button className="primary-button" onClick={() => void save(true)}>
            已核对，保存并启用
          </button>
          <button
            disabled={!title.trim() || !m.mechanism.trim() || !m.variants.trim()}
            onClick={() => void idea()}
          >
            确认原创，存为新书灵感
          </button>
        </div>
      </section>
    </div>
  );
}
