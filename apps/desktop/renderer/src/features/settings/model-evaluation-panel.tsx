import { useEffect, useRef, useState } from 'react';
import type {
  ModelEvaluationReport,
  ModelSupportProfile,
  ProviderSummary,
} from '@worldforge/contracts';
import type { RendererBridgeAdapter } from '../../bridge/renderer-bridge-adapter.js';
import { authorConfirm } from '../../runtime/author-dialog.js';
import { authorErrorSummary } from '../../presentation/author-error-message.js';

export interface ModelEvaluationPanelProps {
  readonly bridge: RendererBridgeAdapter;
  readonly projectId: string | null;
  readonly provider: ProviderSummary;
  readonly disabled: boolean;
}

export function ModelEvaluationPanel({
  bridge,
  projectId,
  provider,
  disabled,
}: ModelEvaluationPanelProps) {
  const [report, setReport] = useState<ModelEvaluationReport | null>(null);
  const [profile, setProfile] = useState<ModelSupportProfile | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const lifetime = useRef(0);
  const activeId = useRef<string | null>(null);
  const starting = useRef(false);
  const busy = pending || report?.state === 'running' || report?.state === 'saving';

  useEffect(() => {
    const token = ++lifetime.current;
    setReport(null);
    setProfile(null);
    setMessage(null);
    setPending(false);
    starting.current = false;
    if (projectId) {
      void bridge.generation
        .getModelSupport({
          projectId,
          providerId: provider.id,
          model: provider.model,
          providerUpdatedAt: provider.updatedAt,
          taskType: 'chapter',
          promptId: 'worldforge.chapter',
          promptVersion: 2,
        })
        .then((outcome) => {
          if (lifetime.current !== token) return;
          if (outcome.state === 'success') setProfile(outcome.data.profile);
          else if (outcome.state === 'failure') setMessage(authorErrorSummary(outcome.error));
        })
        .catch(() => {
          if (lifetime.current === token) setMessage('试写记录未能读取。');
        });
    }
    return () => {
      lifetime.current += 1;
      const evaluationId = activeId.current;
      activeId.current = null;
      if (evaluationId && projectId)
        void bridge.generation
          .evaluateModel({ action: 'cancel', projectId, evaluationId })
          .catch(() => undefined);
    };
  }, [bridge, projectId, provider.id, provider.model, provider.updatedAt]);

  useEffect(() => {
    if (!projectId || !report || !['running', 'saving'].includes(report.state)) return;
    let active = true;
    const timer = setTimeout(() => {
      void bridge.generation
        .evaluateModel(
          { action: 'read', projectId, evaluationId: report.evaluationId },
          { mode: 'replace' },
        )
        .then((outcome) => {
          if (!active) return;
          if (outcome.state === 'success') {
            setReport(outcome.data);
            if (outcome.data.profile) setProfile(outcome.data.profile);
            if (!['running', 'saving'].includes(outcome.data.state)) activeId.current = null;
          } else {
            setMessage(
              outcome.state === 'failure'
                ? authorErrorSummary(outcome.error)
                : '读取试写结果中断。',
            );
            // Do not leave a potentially chargeable run detached from its view.
            void bridge.generation
              .evaluateModel({ action: 'cancel', projectId, evaluationId: report.evaluationId })
              .catch(() => undefined);
            setReport(null);
          }
        })
        .catch(() => {
          if (active) {
            setMessage('试写连接中断，请重新检查。');
            void bridge.generation
              .evaluateModel({ action: 'cancel', projectId, evaluationId: report.evaluationId })
              .catch(() => undefined);
            setReport(null);
          }
        });
    }, 600);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [bridge, projectId, report]);

  async function start() {
    if (!projectId || disabled || busy || starting.current) return;
    starting.current = true;
    const token = lifetime.current;
    try {
      const agreed = await authorConfirm({
        title: '开始六段试写？',
        message: `将使用“${provider.name} · ${provider.model}”生成六段内置练习，不发送你的作品。每段预计200至400字，最多六次调用，可能计费或占用套餐；可随时停止。`,
        confirmLabel: '开始试写',
        cancelLabel: '暂不试写',
      });
      if (!agreed || token !== lifetime.current) return;
      setPending(true);
      setMessage(null);
      setReport(null);
      const outcome = await bridge.generation.evaluateModel(
        {
          action: 'start',
          projectId,
          providerId: provider.id,
          expectedModel: provider.model,
          expectedProviderUpdatedAt: provider.updatedAt,
          consent: 'six-synthetic-writing-requests',
        },
        { mode: 'replace' },
      );
      if (token !== lifetime.current) {
        if (outcome.state === 'success')
          void bridge.generation
            .evaluateModel({ action: 'cancel', projectId, evaluationId: outcome.data.evaluationId })
            .catch(() => undefined);
        return;
      }
      if (outcome.state === 'success') {
        setReport(outcome.data);
        activeId.current = outcome.data.evaluationId;
      } else
        setMessage(
          outcome.state === 'failure' ? authorErrorSummary(outcome.error) : '试写未开始。',
        );
    } catch {
      if (token === lifetime.current) setMessage('试写未开始，请检查连接。');
    } finally {
      if (token === lifetime.current) {
        setPending(false);
        starting.current = false;
      }
    }
  }

  async function cancel() {
    if (!projectId || !report || report.state !== 'running') return;
    const token = lifetime.current;
    try {
      const outcome = await bridge.generation.evaluateModel({
        action: 'cancel',
        projectId,
        evaluationId: report.evaluationId,
      });
      if (token !== lifetime.current) return;
      if (outcome.state === 'success') {
        setReport(outcome.data);
        if (outcome.data.state === 'cancelled') activeId.current = null;
      } else setMessage('停止请求未确认，正在继续核对。');
    } catch {
      if (token === lifetime.current) setMessage('停止请求未确认，正在继续核对。');
    }
  }

  const adapted =
    profile?.status !== 'unverified' &&
    profile?.fixtureSetVersion === 'chapter-adaptation-v1' &&
    Boolean(profile.evaluatedAt) &&
    profile.metrics?.protocolEvidenceVersion === 1 &&
    profile.metrics.protocolSampleCount === 6 &&
    profile.metrics.protocolFixtureCount === 6 &&
    profile.metrics.structuredSchemaRate === 1 &&
    profile.metrics.protocolContentPassRate === 1;
  return (
    <section className="react-feature-card" data-model-evaluation aria-label="模型试写">
      <h3>模型试写</h3>
      <p>用六段练习检查正文是否能完整分段。连接测试不评价写作水平。</p>
      <dl className="react-diagnostic-list">
        <div>
          <dt>正文适配</dt>
          <dd>{adapted ? '已通过六段试写' : profile?.evaluatedAt ? '需重新试写' : '尚未试写'}</dd>
        </div>
        <div>
          <dt>写作水平</dt>
          <dd>尚未独立评估</dd>
        </div>
      </dl>
      {profile?.evaluatedAt ? (
        <small>上次试写：{new Date(profile.evaluatedAt).toLocaleString('zh-CN')}</small>
      ) : null}
      {!projectId ? <p>打开作品后可保存试写结果。</p> : null}
      {disabled ? <p>先保存连接设置。</p> : null}
      <div className="react-button-row">
        <button
          type="button"
          className="quiet-button"
          disabled={!projectId || disabled || busy}
          onClick={() => void start()}
          data-start-model-evaluation
        >
          {busy ? '试写中…' : '开始试写'}
        </button>
        {report?.state === 'running' ? (
          <button
            type="button"
            className="quiet-button"
            onClick={() => void cancel()}
            data-cancel-model-evaluation
          >
            停止
          </button>
        ) : null}
      </div>
      {message ? <p role="status">{message}</p> : null}
      {report ? (
        <div role="status" aria-live="polite">
          {report.state === 'running'
            ? `已检查 ${report.samples.length}/6 段`
            : report.state === 'saving'
              ? '正在保存结果…'
              : report.state === 'completed'
                ? '试写完成，结果已保存。'
                : report.state === 'cancelled'
                  ? '已停止，未更新试写记录。'
                  : '试写未完成，未更新试写记录。'}
        </div>
      ) : null}
      {report?.samples.map((sample) => (
        <details key={sample.id}>
          <summary>
            {sample.label} · {sample.schemaValid && sample.contentValid ? '基本检查通过' : '需检查'}
          </summary>
          {sample.issues.map((issue) => (
            <p key={issue}>{issue}</p>
          ))}
          <p style={{ whiteSpace: 'pre-wrap' }}>{sample.excerpt || '未得到可读正文。'}</p>
        </details>
      ))}
    </section>
  );
}
