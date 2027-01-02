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
export function StudyMethods({
  items,
  initial,
  projectId,
  web,
  run,
  edit,
  notice,
}: {
  items: StudyItem[];
  initial: MethodDraft;
  projectId: string;
  web: boolean;
  run: (action: StudyAction) => Promise<boolean>;
  edit: (draft: MethodDraft) => void;
  notice: (s: string) => void;
}) {
  const [draft, set] = useState(initial);
  const { method: m, item, title, commercial } = draft;
  function patch(p: Partial<StudyMethod>) {
    set({ ...draft, method: { ...m, ...p, approved: false } });
  }
  async function save(approved: boolean) {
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
      edit({ item: null, method: emptyMethod, title: '', commercial: false });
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
        <button
          onClick={() => edit({ item: null, method: emptyMethod, title: '', commercial: false })}
        >
          新建方法
        </button>
        {items.map(
          (i) =>
            i.payload.kind === 'method' && (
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
