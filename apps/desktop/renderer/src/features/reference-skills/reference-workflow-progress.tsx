import { useEffect, useState } from 'react';

import type { WorkflowStageId } from '@worldforge/contracts';

import { WorkbenchIcon } from '../../components/workbench-icon.js';
import type { AuthorNavigationTarget } from '../../shell/navigation-target.js';
import { REFERENCE_WORKFLOW_STAGES, type ReferenceSkillActions } from './reference-skills-model.js';
import {
  buildWorkflowProgress,
  loadWorkflowProgress,
  type WorkflowProgressAction,
  type WorkflowProgressFacts,
  type WorkflowProgressReader,
} from './reference-workflow-progress-model.js';

export interface ReferenceWorkflowProgressSource {
  readonly bridge: WorkflowProgressReader;
  readonly chapterId: string | null;
  readonly onNavigateTarget: (target: AuthorNavigationTarget) => void;
  readonly onOpenReview: (chapterId: string, versionId: string) => void;
}
interface ProgressProps extends ReferenceSkillActions, ReferenceWorkflowProgressSource {
  readonly projectId: string;
  readonly stages: readonly WorkflowStageId[];
  readonly disabled: boolean;
  readonly readOnly: boolean;
  readonly providerAvailable: boolean;
}

export function ReferenceWorkflowProgress(props: ProgressProps) {
  const [chapterId, setChapterId] = useState(props.chapterId);
  const [refresh, setRefresh] = useState(0);
  const [loaded, setLoaded] = useState<{
    readonly scope: string;
    readonly bridge: WorkflowProgressReader;
    readonly facts: WorkflowProgressFacts;
  } | null>(null);
  const scope = `${props.projectId}:${chapterId ?? ''}:${refresh}`;
  useEffect(() => {
    let active = true;
    void loadWorkflowProgress(props.bridge, props.projectId, chapterId).then((facts) => {
      if (active) setLoaded({ scope, bridge: props.bridge, facts });
    });
    return () => {
      active = false;
    };
  }, [props.bridge, props.projectId, chapterId, scope]);
  const facts = loaded?.scope === scope && loaded.bridge === props.bridge ? loaded.facts : null;
  const progress = facts ? buildWorkflowProgress(facts, props.stages) : null;
  const unknown =
    facts?.structureUnavailable || progress?.stages.some((stage) => stage.state === 'unknown');
  const open = (action: WorkflowProgressAction): void => {
    if (props.disabled) return;
    if (action.review) {
      props.onOpenReview(action.review.chapterId, action.review.versionId);
    } else if (action.target) {
      if (props.readOnly && action.target.type === 'draft-block') return;
      props.onNavigateTarget(action.target);
    } else if (action.stageId === 'delivery') props.onOpenDelivery();
    else if (action.stageId === 'review') props.onNavigate('evaluation');
    else if (action.stageId === 'planning') props.onNavigate('plot');
    else props.onNavigate('inspiration');
  };
  const generationChapter =
    facts?.chapter && facts.versions !== null && facts.finalVersionId === null
      ? facts.chapter
      : null;
  const openGeneration = (): void => {
    if (props.disabled || props.readOnly || !generationChapter) return;
    if (!props.providerAvailable) {
      props.onNavigate('agents');
      return;
    }
    props.onNavigateTarget({
      type: 'writing-action',
      projectId: props.projectId,
      chapterId: generationChapter.id,
      generationMode: 'chapter',
    });
  };
  return (
    <section className="reference-workflow-launch" aria-label="创作进度" aria-busy={!facts}>
      <label className="field-label">
        当前章节
        <select
          aria-label="流程章节"
          value={facts?.chapter?.id ?? chapterId ?? ''}
          disabled={!facts || props.disabled || facts.structureUnavailable}
          onChange={(event) => setChapterId(event.target.value || null)}
        >
          {!facts?.chapter ? (
            <option value={chapterId ?? ''}>
              {facts?.chapterMissing ? '原章节已不可用' : '请选择章节'}
            </option>
          ) : null}
          {facts?.chapters?.map((chapter) => (
            <option key={chapter.id} value={chapter.id}>
              {chapter.title}
            </option>
          ))}
        </select>
      </label>
      {!facts ? (
        <p aria-live="polite">正在读取创作进度…</p>
      ) : facts.structureUnavailable ? (
        <p role="alert">暂时无法读取章节，请重试。</p>
      ) : !facts.chapter ? (
        <div>
          <p>
            {facts.chapterMissing ? '原章节已不可用，请重新选择。' : '先安排一个章节，再开始写作。'}
          </p>
          <button type="button" disabled={props.disabled} onClick={() => props.onNavigate('plot')}>
            安排章节
          </button>
        </div>
      ) : (
        <>
          <ol>
            {progress?.stages.map((stage) => {
              const definition = REFERENCE_WORKFLOW_STAGES.find((item) => item.id === stage.id);
              return (
                <li key={stage.id} data-workflow-stage-state={stage.state}>
                  <span className="reference-workflow-stage-copy">
                    <strong>{definition?.title}</strong>
                    <span>{stage.detail}</span>
                    {stage.artifact ? (
                      <button
                        type="button"
                        data-workflow-artifact={stage.id}
                        disabled={
                          props.disabled ||
                          (props.readOnly && stage.artifact.target?.type === 'draft-block')
                        }
                        onClick={() => {
                          if (stage.artifact) open(stage.artifact);
                        }}
                      >
                        {stage.artifact.label}
                        <WorkbenchIcon name="chevron" />
                      </button>
                    ) : null}
                    {stage.id === 'writing' && generationChapter ? (
                      <button
                        type="button"
                        data-workflow-generate
                        disabled={props.disabled || props.readOnly}
                        onClick={openGeneration}
                      >
                        {props.providerAvailable ? '生成建议稿' : '连接模型'}
                        <WorkbenchIcon name="chevron" />
                      </button>
                    ) : null}
                  </span>
                </li>
              );
            })}
          </ol>
          <p>检查针对当前定稿；修改正文后，由你重新确认定稿。</p>
          {progress?.next ? (
            <button
              type="button"
              className="primary-button"
              data-workflow-next={progress.next.stageId}
              disabled={props.disabled || props.readOnly}
              onClick={() => {
                if (progress.next) open(progress.next);
              }}
            >
              {progress.next.label}
              <WorkbenchIcon name="arrow" />
            </button>
          ) : unknown ? (
            <p>部分记录未读到，刷新后再继续。</p>
          ) : null}
        </>
      )}
      <button
        type="button"
        disabled={!facts || props.disabled}
        data-workflow-refresh
        onClick={() => setRefresh((value) => value + 1)}
      >
        {unknown ? '重新读取' : '刷新进度'}
      </button>
    </section>
  );
}
