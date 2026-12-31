import type { RendererBridgeAdapter } from '../../bridge/renderer-bridge-adapter.js';
import { confirmRegisteredUnsavedChanges } from '../../runtime/unsaved-changes.js';
import type { AuthorNavigationTarget } from '../../shell/navigation-target.js';
import { useCanonAuthorReferences } from './canon-author-fields.js';
import type { CanonLinkedTarget } from './canon-link-target.js';
import { ContinuityPanel } from './continuity-panel.js';
import { EntityCanonPanel } from './entity-canon-panel.js';
import { NarrativePlanningPanel } from './narrative-planning-panel.js';
import { StateProposalPanel } from './state-proposal-panel.js';
import { StoryKnowledgeWorkspace } from './story-knowledge-workspace.js';

export type CanonSection = 'entities' | 'continuity' | 'narrative' | 'proposals' | 'knowledge';

const SECTION_DESCRIPTIONS: Readonly<Record<CanonSection, string>> = {
  entities: '建立人物、地点与世界规则，把长期有效的设定保存为已确认事实。',
  continuity: '按章节整理动态状态、时间线与人物知情范围，保持前后连贯。',
  narrative: '安排伏笔的铺设与回收，并记录人物成长中的关键变化。',
  knowledge: '从人物卡、关系图和时间线查看已有故事知识，定位对应内容。',
  proposals: '先审阅智能分析的来源与建议，再决定接受、修改或忽略。',
};

interface CanonWorkbenchProps {
  readonly bridge: RendererBridgeAdapter;
  readonly projectId: string;
  readonly projectName: string;
  readonly readOnly: boolean;
  readonly section: CanonSection;
  readonly linkedTarget?: CanonLinkedTarget | null;
  readonly stateProposalBatchId?: string | null;
  readonly selectedEntityId?: string | null;
  readonly selectedChapterId?: string | null;
  readonly onSectionChange: (section: CanonSection) => void;
  readonly onNavigate: (target: AuthorNavigationTarget) => void;
}

export function CanonWorkbench({
  bridge,
  projectId,
  projectName,
  readOnly,
  section,
  linkedTarget,
  stateProposalBatchId,
  selectedEntityId,
  selectedChapterId,
  onSectionChange,
  onNavigate,
}: CanonWorkbenchProps) {
  const references = useCanonAuthorReferences(bridge, projectId);
  const changeSection = async (nextSection: CanonSection): Promise<void> => {
    if (
      nextSection === section ||
      (await confirmRegisteredUnsavedChanges('切换人物与世界设定分区'))
    ) {
      onSectionChange(nextSection);
    }
  };
  return (
    <section className="canon-workbench" data-canon-dialog aria-label="设定工作台">
      <header className="feature-heading">
        <div>
          <p className="eyebrow">人物与世界</p>
          <h1>设定与连续性工作台</h1>
          <p>{projectName} · 让人物有来处，让每一次变化有依据。</p>
        </div>
        {readOnly ? (
          <span className="canon-readonly-badge" role="status">
            只读保护
          </span>
        ) : null}
      </header>
      <nav
        className="feature-tabs canon-section-navigation"
        aria-label="设定工作台分区"
        aria-describedby="canon-section-description"
      >
        <Tab
          current={section === 'entities'}
          label="人物与世界设定"
          onClick={() => changeSection('entities')}
        />
        <Tab
          current={section === 'continuity'}
          label="动态状态与时间线"
          marker="open-continuity"
          onClick={() => changeSection('continuity')}
        />
        <Tab
          current={section === 'narrative'}
          label="伏笔与弧光"
          marker="open-narrative-planning"
          onClick={() => changeSection('narrative')}
        />
        <Tab
          current={section === 'knowledge'}
          label="故事知识"
          marker="open-story-knowledge"
          onClick={() => changeSection('knowledge')}
        />
        <Tab
          current={section === 'proposals'}
          label="智能审阅"
          marker="open-state-proposals"
          onClick={() => changeSection('proposals')}
        />
      </nav>
      <p className="canon-section-description" id="canon-section-description">
        {SECTION_DESCRIPTIONS[section]}
      </p>
      {section === 'entities' ? (
        <EntityCanonPanel
          onNavigate={onNavigate}
          bridge={bridge}
          projectId={projectId}
          readOnly={readOnly}
          selectedEntityId={selectedEntityId ?? null}
        />
      ) : null}
      {section === 'continuity' ? (
        <ContinuityPanel
          key={linkedTarget?.id ?? 'continuity'}
          linkedTarget={
            linkedTarget?.type === 'relationship' || linkedTarget?.type === 'timeline'
              ? linkedTarget
              : null
          }
          onNavigate={onNavigate}
          bridge={bridge}
          projectId={projectId}
          projectName={projectName}
          readOnly={readOnly}
          references={references}
        />
      ) : null}
      {section === 'narrative' ? (
        <NarrativePlanningPanel
          key={linkedTarget?.id ?? 'narrative'}
          linkedTarget={
            linkedTarget?.type === 'arc' || linkedTarget?.type === 'milestone' ? linkedTarget : null
          }
          bridge={bridge}
          projectId={projectId}
          projectName={projectName}
          readOnly={readOnly}
          references={references}
        />
      ) : null}
      {section === 'knowledge' ? (
        <StoryKnowledgeWorkspace
          bridge={bridge}
          projectId={projectId}
          readOnly={readOnly}
          selectedEntityId={selectedEntityId ?? null}
          selectedChapterId={selectedChapterId ?? null}
          onNavigate={onNavigate}
        />
      ) : null}
      {section === 'proposals' ? (
        <StateProposalPanel
          key={`${projectId}:${selectedChapterId ?? 'all'}:${stateProposalBatchId ?? 'proposals'}`}
          selectedBatchId={stateProposalBatchId ?? null}
          selectedChapterId={selectedChapterId ?? null}
          bridge={bridge}
          projectId={projectId}
          projectName={projectName}
          readOnly={readOnly}
        />
      ) : null}
    </section>
  );
}

function Tab({
  current,
  label,
  marker,
  onClick,
}: {
  readonly current: boolean;
  readonly label: string;
  readonly marker?:
    'open-continuity' | 'open-narrative-planning' | 'open-state-proposals' | 'open-story-knowledge';
  readonly onClick: () => void;
}) {
  return (
    <button
      aria-current={current ? 'page' : undefined}
      className={current ? 'is-active' : ''}
      data-open-continuity={marker === 'open-continuity' ? '' : undefined}
      data-open-narrative-planning={marker === 'open-narrative-planning' ? '' : undefined}
      data-open-state-proposals={marker === 'open-state-proposals' ? '' : undefined}
      data-open-story-knowledge={marker === 'open-story-knowledge' ? '' : undefined}
      type="button"
      onClick={onClick}
    >
      {label}
    </button>
  );
}
