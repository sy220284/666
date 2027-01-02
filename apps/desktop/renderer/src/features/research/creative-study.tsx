import { reportGroups } from './study-guides.js';
import { registerStudyWindow } from '../../runtime/study-refresh.js';
import { startSingleFlightPolling } from '../../runtime/single-flight-polling.js';
import { useEffect, useRef, useState, useCallback } from 'react';
import type {
  StudyAction,
  StudyItem,
  StudyReport,
  StudyResponse,
  ProviderSummary,
  ResearchAttachment,
} from '@worldforge/contracts';
import type { RendererBridgeAdapter } from '../../bridge/renderer-bridge-adapter.js';
import { authorErrorSummary } from '../../presentation/author-error-message.js';
import { StudyMarket } from './study-market.js';
import { StudyMethods, emptyMethod, refOf, type MethodDraft } from './study-methods.js';
import { StudyCompare, StudyReports } from './study-reports.js';

interface Props {
  bridge: RendererBridgeAdapter;
  projectId: string;
  attachments: readonly ResearchAttachment[];
  close: () => void;
}
export function CreativeStudy({ bridge, projectId, attachments, close }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const paused = useRef(false);
  const mounted = useRef(false);
  const [message, notice] = useState('正在读取创作研究…');
  const [busy, setBusy] = useState(true);
  const [state, update] = useState<StudyResponse>({ items: [], commercial: false });
  const [tab, open] = useState('参考书库');
  const [draft, setDraft] = useState<MethodDraft>({
    item: null,
    method: emptyMethod,
    title: '',
    commercial: false,
  });
  const [unsaved, mark] = useState(false);
  const [generation, reset] = useState(0);
  const [providers, setProviders] = useState<ProviderSummary[]>([]);
  const [connection, connect] = useState('');
  const [approval, promptUser] = useState<{
    message: string;
    resolve: (ok: boolean) => void;
  } | null>(null);
  function confirmScope(text: string) {
    return new Promise<boolean>((resolve) =>
      promptUser({
        message: text,
        resolve: (ok) => {
          promptUser(null);
          resolve(ok);
        },
      }),
    );
  }
  const [rates, price] = useState({ input: 0, output: 0, total: 0 });
  const [spend, account] = useState('');
  const [limit, budget] = useState(3);
  const [tokens, maxTokens] = useState(2048);
  const [web, commercial] = useState(false);
  const [questions, setQuestions] = useState({ general: '', market: '', serial: '' });
  const scope = tab === '扫榜中心' ? 'market' : state.commercial && web ? 'serial' : 'general';
  const focus = questions[scope];
  function setFocus(value: string) {
    setQuestions((old) => ({ ...old, [scope]: value }));
  }
  const [attachment, choose] = useState('');
  const [bookId, select] = useState('');
  const [mode, change] = useState<StudyReport['mode']>('快速');
  const [from, first] = useState(1);
  const [to, last] = useState(1);
  const [preview, show] = useState('');
  const [running, setRunning] = useState(false);
  const [confirm, ask] = useState<StudyItem | null>(null);
  const books = state.items.filter((i) => i.payload.kind === 'book');
  const current = books.find((i) => i.id === bookId) ?? books[0];
  const [basis, chooseBasis] = useState('');
  const groups = mode === '综合' && current ? reportGroups(state.items, [current.id], web) : [];
  const selectedBasis = groups.find(([key]) => key === basis) ?? groups[0];
  const count = current?.payload.kind === 'book' ? current.payload.count : 0;
  const saved = providers.find((p) => p.id === connection);

  useEffect(() => {
    const el = dialog.current;
    el?.showModal();
    const unregister = registerStudyWindow(bridge, projectId);
    mounted.current = true;
    let active = true;
    void bridge.research
      .study({ projectId, action: { type: 'list' } })
      .then((result) => {
        if (!active) return;
        if (result.state === 'success') {
          update(result.data);
          notice('研究资料不会自动进入正文或人物设定。');
        } else notice('研究资料读取失败，请重新打开。');
      })
      .catch(() => notice('研究资料读取失败。'))
      .finally(() => {
        if (active) setBusy(false);
      });
    void bridge.providers
      .list({ mode: 'share' })
      .then((result) => {
        if (active && result.state === 'success')
          setProviders(result.data.providers.filter((p) => p.protocol !== 'custom'));
      })
      .catch(() => notice('智能连接不可用，可以使用本地统计。'));
    return () => {
      active = false;
      mounted.current = false;
      paused.current = true;
      unregister();
      el?.close();
    };
  }, [bridge, projectId]);
  const activeRequest = useRef(false);
  const send = useCallback(
    async (action: StudyAction): Promise<StudyResponse | null> => {
      if (activeRequest.current) return null;
      activeRequest.current = true;
      setBusy(true);
      try {
        const result = await bridge.research.study({ projectId, action });
        if (result.state === 'failure' && action.type === 'fetch') {
          notice('公开页面无法读取或格式已变，已保留历史快照。可改用手动导入。');
          return null;
        }
        if (result.state === 'failure' && action.type === 'analyse') {
          notice(
            '本批未能完成或证据无法核对。请检查范围、连接和预算，之前的批次已保留。' +
              authorErrorSummary(result.error),
          );
          return null;
        }
        if (result.state !== 'success') {
          notice(result.state === 'failure' ? authorErrorSummary(result.error) : '操作未完成。');
          return null;
        }
        const next = result.data;
        if (action.type === 'analyse')
          update((s) => ({
            commercial: next.commercial,
            items: [...next.items, ...s.items.filter((i) => !i.commercial || next.commercial)],
          }));
        else if (action.type !== 'read' && action.type !== 'refresh') update(next);
        if (action.type === 'refresh' && !next.notice) return next;
        if (!next.commercial) {
          commercial(false);
          if (tab === '扫榜中心') open('参考书库');
        }
        notice(next.notice ?? '已完成。');
        return next;
      } catch {
        notice('未完成，请核对来源、范围和智能连接。已保存的结果仍可使用。');
        return null;
      } finally {
        activeRequest.current = false;
        setBusy(false);
      }
    },
    [bridge, projectId, tab],
  );
  const run = async (a: StudyAction) => Boolean(await send(a));
  useEffect(() => {
    if (!state.commercial || busy || running || approval || confirm) return;
    return startSingleFlightPolling({
      intervalMs: 60000,
      onResult: () => true,
      poll: async () => {
        if (activeRequest.current) return;
        if (!state.items.some((i) => i.payload.kind === 'watch')) return;
        const r = await send({ type: 'refresh' });
        if (r?.notice) await send({ type: 'list' });
      },
    });
  }, [state, running, busy, send, approval, confirm]);
  function leave() {
    if (!unsaved) close();
    else
      void confirmScope('方法有未保存的修改，确认放弃并关闭？').then((ok) => {
        if (ok) close();
      });
  }
  function replaceDraft(d: MethodDraft) {
    if (!unsaved) edit(d);
    else
      void confirmScope('确认放弃当前方法的未保存修改？').then((ok) => {
        if (ok) edit(d);
      });
  }
  function edit(d: MethodDraft) {
    mark(false);
    setDraft(d);
    reset((v) => v + 1);
    open('方法库');
  }
  async function analyse(item: StudyItem, selection: number[] = []) {
    const market = item.payload.kind === 'snapshot',
      single = market || mode === '综合';
    if (
      mode === '综合' &&
      !market &&
      !state.items.some(
        (x) =>
          x.payload.kind === 'report' &&
          x.payload.origin.id === item.id &&
          x.payload.mode !== '综合' &&
          x.commercial === web,
      )
    ) {
      notice('请先以同一模式完成逐章拆书，再进行综合分析。');
      return;
    }
    const start = single ? 1 : from,
      end = single ? 1 : to;
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 1 ||
      end < start ||
      (!single && end > count) ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 100 ||
      (saved && (!Number.isInteger(tokens) || tokens < 512 || tokens > 8192))
    ) {
      notice('请检查章节范围和调用次数。');
      return;
    }
    if (
      saved &&
      !(await confirmScope(
        '将逐批发送所选材料及关注点至 ' +
          saved.name +
          ' · ' +
          saved.model +
          '。范围为' +
          item.title +
          (market
            ? '，勾选 ' + selection.length + ' 本'
            : single
              ? '，已保存的逐章笔记'
              : '，第 ' + start + ' 至 ' + end + ' 章') +
          '，每批约一万字符，本轮最多调用 ' +
          limit +
          ' 次。' +
          (single && !market && selectedBasis
            ? '综合依据为' + selectedBasis[1].label + '，共 ' + selectedBasis[1].parts + ' 批。'
            : '') +
          (rates.total > 0
            ? '本轮预算 ' + rates.total + ' 元，按填写的单价估算。'
            : '本轮未设置费用预算。') +
          '请确认拥有分析权限。',
      ))
    )
      return;
    let calls = 0;
    let spent = 0;
    account('');
    const reserve = (48000 * rates.input + tokens * rates.output) / 1000000;
    if (saved && rates.total > 0 && (!rates.input || !rates.output || rates.total < reserve)) {
      notice('请填写两种单价，并确保预算能容纳一批。');
      return;
    }
    let changed = false;
    paused.current = false;
    setRunning(true);
    try {
      for (let n = start; n <= end; n++) {
        let part: number | undefined = 1;
        while (part) {
          if (
            paused.current ||
            (saved && (calls >= limit || (rates.total > 0 && spent + reserve > rates.total)))
          ) {
            const reason = paused.current
              ? '已按要求暂停'
              : calls >= limit
                ? '已达到调用上限'
                : '剩余预算不足一批';
            notice(
              '已暂停。' +
                reason +
                '。下一批在' +
                (single ? '所选材料' : '第' + n + '章') +
                '第' +
                part +
                '批。再次运行同一范围将复用已有分析。',
            );
            return;
          }
          notice('正在分析第 ' + n + ' 章或样本，第 ' + part + ' 批。');
          const result: StudyResponse | null = await send({
            type: 'analyse',
            origin: refOf(item),
            ...(!market && mode === '综合' && selectedBasis
              ? { sourceAnalysisKey: selectedBasis[0] }
              : {}),
            mode: market ? '扫榜' : mode,
            commercial: market || (state.commercial && web),
            focus: saved ? focus : '',
            ordinal: n,
            part,
            selection,
            provider: saved
              ? { id: saved.id, model: saved.model, updatedAt: saved.updatedAt, tokens }
              : null,
          });
          if (!result) return;
          if (!result.notice) {
            calls++;
            if (saved) {
              const r = result.items[0]?.payload;
              const usage = r?.kind === 'report' ? r.usage : undefined;
              spent += usage
                ? (usage.input * rates.input + usage.output * rates.output) / 1000000
                : reserve;
              account(
                '本轮已调用 ' +
                  calls +
                  (rates.input && rates.output
                    ? ' 次，按所填单价累计约 ' +
                      spent.toFixed(6) +
                      ' 元。缺用量回传的批次按预留量估算。'
                    : ' 次，未填写完整单价，暂不估算费用。'),
              );
            }
            changed = true;
          }
          part = result.nextPart;
        }
      }
      open('研究报告');
      notice('所选范围已完成。请核对证据后再提炼方法。');
    } finally {
      if (changed && !market && !single && mounted.current) {
        const refreshed = await bridge.research
          .study({ projectId, action: { type: 'list' } })
          .catch(() => null);
        if (refreshed?.state === 'success') update(refreshed.data);
      }
      setRunning(false);
    }
  }
  const referenceFiles = attachments.filter((i) =>
    ['text/plain', 'text/markdown'].includes(i.mediaType),
  );
  const chosen = referenceFiles.find((i) => i.id === attachment) ?? referenceFiles[0];
  const disabled = busy || running || Boolean(approval);
  return (
    <dialog
      ref={dialog}
      className="creative-study"
      aria-label="创作研究"
      onCancel={(e) => {
        e.preventDefault();
        if (!disabled) leave();
      }}
    >
      <header>
        <div className="button-row">
          <strong>创作研究</strong>
          {[
            '参考书库',
            ...(state.commercial ? ['扫榜中心'] : []),
            '研究报告',
            '多书对照',
            '方法库',
          ].map((t) => (
            <button
              key={t}
              disabled={disabled}
              aria-pressed={t === tab}
              onClick={() => {
                open(t);
                ask(null);
              }}
            >
              {t}
            </button>
          ))}
          <button disabled={disabled} onClick={leave}>
            返回资料
          </button>
        </div>
        <p role="status">
          {message}{' '}
          {running && (
            <button
              onClick={() => {
                paused.current = true;
                notice('本批结束后暂停。');
              }}
            >
              本批后暂停
            </button>
          )}
        </p>
        {spend && <p>{spend}</p>}
        {approval && (
          <section role="alert">
            <p>{approval.message}</p>
            <button onClick={() => approval.resolve(true)}>确认继续</button>
            <button onClick={() => approval.resolve(false)}>取消操作</button>
          </section>
        )}
        {confirm && (
          <div>
            确认移除「{confirm.title}」及其关联报告？关联方法会停用。
            <button
              disabled={disabled}
              onClick={() =>
                void run({ type: 'remove', item: refOf(confirm) }).then((ok) => {
                  if (ok) {
                    ask(null);
                    show('');
                    if (tab === '方法库')
                      edit({ item: null, title: '', commercial: false, method: emptyMethod });
                  }
                })
              }
            >
              确认移除
            </button>
            <button onClick={() => ask(null)}>取消</button>
          </div>
        )}
      </header>
      <fieldset disabled={disabled || Boolean(confirm)}>
        {(tab === '参考书库' || tab === '扫榜中心') && (
          <details className="feature-card">
            <summary>
              分析设置 · {saved ? saved.name + ' · 最多 ' + limit + ' 次' : '本地统计，不调用模型'}
            </summary>
            <p>
              本地仅统计文本特征和线索。选择智能连接后可分析人物、因果、情绪与写作机制。每次启动会确认发送范围。
            </p>
            <div className="button-row">
              <select
                aria-label="分析方式"
                value={connection}
                onChange={(e) => connect(e.target.value)}
              >
                <option value="">本地统计</option>
                {providers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} · {p.model}
                  </option>
                ))}
              </select>
              {saved && (
                <>
                  <label>
                    本轮调用上限
                    <input
                      type="number"
                      value={limit}
                      min={1}
                      max={100}
                      onChange={(e) => budget(Number(e.target.value))}
                    />
                  </label>
                  <label>
                    单批输出词元上限
                    <input
                      type="number"
                      min={512}
                      max={8192}
                      value={tokens}
                      onChange={(e) => maxTokens(Number(e.target.value))}
                    />
                  </label>
                  <label>
                    每百万输入词元单价（元）
                    <input
                      aria-label="输入单价"
                      type="number"
                      min="0"
                      value={rates.input}
                      onChange={(e) =>
                        price({ ...rates, input: Math.max(0, Number(e.target.value)) })
                      }
                    />
                  </label>
                  <label>
                    每百万输出词元单价（元）
                    <input
                      aria-label="输出单价"
                      type="number"
                      min="0"
                      value={rates.output}
                      onChange={(e) =>
                        price({ ...rates, output: Math.max(0, Number(e.target.value)) })
                      }
                    />
                  </label>
                  <label>
                    本轮费用预算（元）
                    <input
                      aria-label="费用预算"
                      type="number"
                      min="0"
                      value={rates.total}
                      onChange={(e) =>
                        price({ ...rates, total: Math.max(0, Number(e.target.value)) })
                      }
                    />
                  </label>
                  <p>
                    预算为零时仅限制调用次数。每批按四万八千输入词元及输出上限预留，剩余额度不足就暂停。平台计费可能不同。
                  </p>
                  <label>
                    关注点
                    <input
                      value={focus}
                      maxLength={600}
                      onChange={(e) => setFocus(e.target.value)}
                    />
                  </label>
                  <div className="button-row">
                    {(tab === '扫榜中心'
                      ? ['题材分布', '书名与简介', '新人机会', '竞争与差异化', '原创选题']
                      : [
                          '作品概览',
                          '故事结构',
                          '章节功能',
                          '人物动机',
                          '人物关系',
                          '世界规则',
                          '双时间线',
                          '因果链',
                          '伏笔回收',
                          '节奏变化',
                          '情绪曲线',
                          '文风特征',
                          ...(state.commercial && web
                            ? [
                                '黄金三章',
                                '读者承诺',
                                '核心梗',
                                '能力与代价',
                                '爽点循环',
                                '期待管理',
                                '章末追读',
                                '情绪价值',
                                '升级体系',
                                '长线续航',
                                '商业卖点',
                                '同质化',
                                '付费节点',
                              ]
                            : []),
                        ]
                    ).map((k) => (
                      <button
                        key={k}
                        aria-pressed={focus.split('、').includes(k)}
                        onClick={() =>
                          setFocus(
                            (focus.split('、').includes(k)
                              ? focus.split('、').filter((v) => v !== k)
                              : [focus, k]
                            )
                              .filter(Boolean)
                              .join('、')
                              .slice(0, 600),
                          )
                        }
                      >
                        {k}
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
          </details>
        )}
        {tab === '参考书库' && (
          <>
            <div className="study-columns">
              <section>
                <h3>参考书与本书快照</h3>
                <p>
                  先在资料笔记中加入有权使用的 UTF-8 文本或 Markdown
                  附件。支持中文章名、一级标题和章节分隔标记。每个文件最多 32 兆。
                </p>
                <label>
                  可见笔记的附件
                  <select value={chosen?.id ?? ''} onChange={(e) => choose(e.target.value)}>
                    {referenceFiles.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.displayName}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="button-row">
                  <button
                    disabled={!chosen}
                    onClick={() =>
                      chosen &&
                      void run({ type: 'import', attachmentId: chosen.id, update: null }).then(
                        (ok) => {
                          if (ok) {
                            select('');
                            show('');
                          }
                        },
                      )
                    }
                  >
                    导入参考书
                  </button>
                  <button
                    onClick={() =>
                      void run({ type: 'own', update: null }).then((ok) => {
                        if (ok) {
                          select('');
                          show('');
                        }
                      })
                    }
                  >
                    保存本书快照
                  </button>
                </div>
                {books.map((i) => (
                  <p key={i.id}>
                    <button
                      aria-pressed={current?.id === i.id}
                      onClick={() => {
                        select(i.id);
                        first(1);
                        last(1);
                        show('');
                      }}
                    >
                      {i.title} · {i.payload.kind === 'book' && i.payload.count} 章
                    </button>
                  </p>
                ))}
              </section>
              {current && current.payload.kind === 'book' && (
                <section>
                  <h3>{current.title}</h3>
                  <div className="button-row">
                    <button
                      disabled={!current.payload.own && !chosen}
                      onClick={async () => {
                        if (
                          !(await confirmScope(
                            '使用' +
                              (current.payload.kind === 'book' && current.payload.own
                                ? '当前已保存稿'
                                : chosen?.displayName) +
                              '更新索引？变化章节与综合报告会失效。',
                          ))
                        )
                          return;
                        void run(
                          current.payload.kind === 'book' && current.payload.own
                            ? { type: 'own', update: refOf(current) }
                            : { type: 'import', update: refOf(current), attachmentId: chosen!.id },
                        ).then(() => show(''));
                      }}
                    >
                      更新索引
                    </button>
                    <button onClick={() => ask(current)}>移除参考书</button>
                  </div>
                  <p>每批保存，断开后可按同样设置续跑。综合分析读取已有同模式逐章报告。</p>
                  <div className="button-row">
                    <select
                      aria-label="拆书深度"
                      value={mode}
                      onChange={(e) => change(e.target.value as StudyReport['mode'])}
                    >
                      {['快速', '标准', '深度', '综合'].map((m) => (
                        <option key={m}>{m}</option>
                      ))}
                    </select>
                    {mode === '综合' && selectedBasis && (
                      <label>
                        综合依据
                        <select
                          aria-label="综合依据"
                          value={selectedBasis[0]}
                          onChange={(e) => chooseBasis(e.target.value)}
                        >
                          {groups.map(([key, g], index) => (
                            <option key={key} value={key}>
                              第{index + 1}组 · {g.label} · {g.parts} 批
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    {mode !== '综合' && (
                      <>
                        <label>
                          起章
                          <input
                            type="number"
                            value={from}
                            min={1}
                            max={count}
                            onChange={(e) => first(Number(e.target.value))}
                          />
                        </label>
                        <label>
                          止章
                          <input
                            type="number"
                            value={to}
                            min={1}
                            max={count}
                            onChange={(e) => last(Number(e.target.value))}
                          />
                        </label>
                        <button
                          onClick={() => {
                            first(1);
                            last(count);
                          }}
                        >
                          全书
                        </button>
                      </>
                    )}
                    {state.commercial && (
                      <>
                        <label>
                          <input
                            type="checkbox"
                            checked={web}
                            onChange={(e) => commercial(e.target.checked)}
                          />
                          商业网文分析
                        </label>
                        <button
                          onClick={() => {
                            first(1);
                            last(Math.min(3, count));
                            change('深度');
                            commercial(true);
                          }}
                        >
                          黄金三章
                        </button>
                      </>
                    )}
                    <button
                      onClick={() =>
                        void send({ type: 'read', book: refOf(current), ordinal: from }).then((r) =>
                          show(
                            r?.chapter
                              ? r.chapter.title + '\n' + r.chapter.body.slice(0, 1200)
                              : '',
                          ),
                        )
                      }
                    >
                      预览起章
                    </button>
                    <button className="primary-button" onClick={() => void analyse(current)}>
                      开始或续跑
                    </button>
                  </div>
                  <p>{preview}</p>
                </section>
              )}
            </div>
          </>
        )}
        {tab === '扫榜中心' && state.commercial && (
          <StudyMarket
            openBook={(id) => {
              select(id);
              first(1);
              last(1);
              change('深度');
              commercial(true);
              show('');
              open('参考书库');
            }}
            items={state.items}
            run={run}
            analyse={(i, r) => void analyse(i, r)}
            notice={notice}
            edit={replaceDraft}
          />
        )}
        {tab === '多书对照' && <StudyCompare items={state.items} />}
        {tab === '研究报告' && (
          <StudyReports items={state.items} edit={replaceDraft} read={send} remove={ask} />
        )}
        {tab === '方法库' && (
          <StudyMethods
            key={generation}
            initial={draft}
            reset={edit}
            change={(d) => {
              mark(true);
              setDraft(d);
            }}
            items={state.items}
            projectId={projectId}
            web={state.commercial}
            run={run}
            edit={replaceDraft}
            notice={notice}
          />
        )}
        {tab === '方法库' && draft.item && (
          <button onClick={() => ask(draft.item)}>移除此方法</button>
        )}
        {tab === '扫榜中心' && (
          <details>
            <summary>管理快照</summary>
            {state.items.map(
              (i) =>
                i.payload.kind === 'snapshot' && (
                  <p key={i.id}>
                    <button onClick={() => ask(i)}>移除 {i.title}</button>
                  </p>
                ),
            )}
          </details>
        )}
      </fieldset>
    </dialog>
  );
}
