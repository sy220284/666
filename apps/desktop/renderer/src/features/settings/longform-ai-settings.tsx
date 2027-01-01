import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';

import type {
  LongformAiSettings,
  ProjectStructure,
  ProjectWorkspaceSummary,
  ProviderSummary,
  StoryDigest,
  StyleDeviation,
} from '@worldforge/contracts';

import type { RendererBridgeAdapter } from '../../bridge/renderer-bridge-adapter.js';
import { authorErrorSummary } from '../../presentation/author-error-message.js';
import { WebNovelSettings } from './web-novel-settings.js';
import { TaskGenerationSettings } from './task-generation-settings.js';
import { useUnsavedChangesGuard } from '../../runtime/unsaved-changes.js';

const TASK_TYPES = [
  'skeleton',
  'chapter',
  'rewrite',
  'merge',
  'validate',
  'state_extract',
  'idea_explore',
  'journal_summarize',
] as const;

type TaskType = (typeof TASK_TYPES)[number];
type StyleProfile = LongformAiSettings['styleProfiles'][number];

export interface LongformAiSettingsPanelProps {
  readonly bridge: RendererBridgeAdapter;
  readonly project: ProjectWorkspaceSummary;
  readonly providers: readonly ProviderSummary[];
  readonly readOnly: boolean;
  readonly section?: 'all' | 'style';
}

export function LongformAiSettingsPanel({
  bridge,
  project,
  providers,
  readOnly,
  section = 'all',
}: LongformAiSettingsPanelProps) {
  const [settings, setSettings] = useState<LongformAiSettings | null>(null);
  const [digests, setDigests] = useState<readonly StoryDigest[]>([]);
  const [digestsLoaded, setDigestsLoaded] = useState(false);
  const [structure, setStructure] = useState<ProjectStructure | null>(null);
  const [pending, setPending] = useState<string | null>('load');
  const [message, setMessage] = useState('正在读取这部作品的长篇创作设置…');
  const [profileName, setProfileName] = useState('');
  const [profileInstructions, setProfileInstructions] = useState('');
  const [sampleSelection, setSampleSelection] = useState<readonly string[] | null>(null);
  const [sceneName, setSceneName] = useState('');
  const [sceneInstructions, setSceneInstructions] = useState('');
  const [evaluationVersion, setEvaluationVersion] = useState('');
  const [evaluationScene, setEvaluationScene] = useState('');
  const [styleResult, setStyleResult] = useState<StyleDeviation | null>(null);
  const styleEvaluationRequest = useRef<AbortController | null>(null);
  const { dirty, markDirty, clearDirty } = useUnsavedChangesGuard('长篇创作设置');

  useEffect(() => {
    const controller = new AbortController();
    clearDirty();
    setSettings(null);
    setDigests([]);
    setDigestsLoaded(false);
    setStructure(null);
    setSampleSelection(null);
    setSceneName('');
    setSceneInstructions('');
    setEvaluationVersion('');
    setEvaluationScene('');
    setStyleResult(null);
    setPending('load');
    setMessage('正在读取这部作品的长篇创作设置…');
    void Promise.all([
      bridge.longformAi.getSettings(project.projectId, {
        mode: 'replace',
        laneKey: `longform-settings:${project.projectId}`,
        signal: controller.signal,
      }),
      bridge.longformAi.listDigests(
        { projectId: project.projectId, limit: 500 },
        {
          mode: 'replace',
          laneKey: `longform-digests:${project.projectId}`,
          signal: controller.signal,
        },
      ),
      bridge.planning.listStructure(project.projectId, {
        mode: 'replace',
        laneKey: `longform-structure:${project.projectId}`,
        signal: controller.signal,
      }),
    ]).then(([settingsOutcome, digestOutcome, structureOutcome]) => {
      if (controller.signal.aborted) return;
      if (settingsOutcome.state === 'success') setSettings(settingsOutcome.data);
      if (digestOutcome.state === 'success') {
        setDigests(digestOutcome.data.digests);
        setDigestsLoaded(true);
      }
      if (structureOutcome.state === 'success') setStructure(structureOutcome.data);
      const failure = [settingsOutcome, digestOutcome, structureOutcome].find(
        (outcome) => outcome.state === 'failure',
      );
      setPending(null);
      setMessage(
        failure?.state === 'failure'
          ? `部分内容读取失败 · ${authorErrorSummary(failure.error)}`
          : '长篇记忆、文风和任务分配已读取。',
      );
    });
    return () => {
      controller.abort();
      styleEvaluationRequest.current?.abort();
    };
  }, [bridge, clearDirty, project.projectId]);

  const finalSamples = useMemo(
    () =>
      (structure?.volumes ?? []).flatMap((volume) =>
        volume.chapters.flatMap((chapter) =>
          chapter.finalVersionId
            ? [{ id: chapter.finalVersionId, label: `${volume.title} / ${chapter.title}` }]
            : [],
        ),
      ),
    [structure],
  );
  const finalVersionIds = finalSamples.map((sample) => sample.id);
  const selectedSampleIds = sampleSelection ?? finalVersionIds.slice(-12);
  const activeProfileId = settings?.activeStyleProfileId;
  const activeProfile = settings?.styleProfiles.find((profile) => profile.id === activeProfileId);
  const evaluationScenes = [
    ...new Set(activeProfile?.sceneMappings.map((scene) => scene.sceneType)),
  ];
  const effectiveEvaluationScene = evaluationScenes.includes(evaluationScene)
    ? evaluationScene
    : '';
  const credentialProviders = providers.filter((provider) => provider.credentialConfigured);

  const saveSettings = async (): Promise<void> => {
    if (!settings || readOnly) return;
    setPending('save');
    setMessage('正在保存长篇创作设置…');
    const outcome = await bridge.longformAi.updateSettings(
      {
        projectId: project.projectId,
        authority: 'author',
        expectedUpdatedAt: settings.updatedAt,
        settings: {
          schemaVersion: 1,
          webNovel: settings.webNovel,
          activeStyleProfileId: settings.activeStyleProfileId,
          styleProfiles: settings.styleProfiles,
          taskRoutes: settings.taskRoutes,
        },
      },
      { mode: 'reject', requestKey: `longform-settings-save:${project.projectId}` },
    );
    setPending(null);
    if (outcome.state === 'success') {
      setSettings(outcome.data);
      if (
        !profileName.trim() &&
        !profileInstructions.trim() &&
        !sceneName.trim() &&
        !sceneInstructions.trim()
      )
        clearDirty();
      const savedMode = outcome.data.webNovel?.enabled ? '网文模式' : '普通写作';
      const confirmation = `长篇创作设置已保存，当前使用${savedMode}。`;
      setMessage(section === 'style' ? '文风已保存。' : confirmation);
    } else if (outcome.state === 'failure') {
      setMessage(`保存失败 · ${authorErrorSummary(outcome.error)}`);
    }
  };

  const rebuildMemory = async (): Promise<void> => {
    if (readOnly) return;
    setPending('rebuild');
    setMessage('正在根据已定稿正文重建长篇记忆…');
    const outcome = await bridge.longformAi.rebuildDigests(
      { projectId: project.projectId, scopeType: 'project', scopeId: project.projectId },
      { mode: 'reject', requestKey: `longform-rebuild:${project.projectId}` },
    );
    if (outcome.state === 'success') {
      const digestOutcome = await bridge.longformAi.listDigests(
        { projectId: project.projectId, limit: 500 },
        {
          mode: 'replace',
          laneKey: `longform-digests:${project.projectId}`,
        },
      );
      setPending(null);
      if (digestOutcome.state === 'success') {
        setDigests(digestOutcome.data.digests);
        setDigestsLoaded(true);
        setMessage(
          `长篇记忆已更新，共整理 ${outcome.data.rebuilt.length} 项；${outcome.data.skippedUnfinalizedChapters} 章尚未定稿，未纳入记忆。`,
        );
      } else if (digestOutcome.state === 'failure') {
        setMessage(`长篇记忆已更新，但列表刷新失败 · ${authorErrorSummary(digestOutcome.error)}`);
      }
    } else if (outcome.state === 'failure') {
      setPending(null);
      setMessage(`长篇记忆重建失败 · ${authorErrorSummary(outcome.error)}`);
    }
  };

  const addManualProfile = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (!settings || !profileName.trim()) return;
    const instructions = instructionLines(profileInstructions);
    if (!instructions.length) {
      setMessage('请至少填写一条可执行的文风说明。');
      return;
    }
    const profile = createProfile({
      name: profileName.trim(),
      origin: 'manual',
      instructions,
      sampleVersionIds: [],
    });
    markDirty();
    setSettings({
      ...settings,
      activeStyleProfileId: settings.activeStyleProfileId ?? profile.id,
      styleProfiles: [...settings.styleProfiles, profile],
    });
    setProfileName('');
    setProfileInstructions('');
    setMessage('手动文风档案已加入草稿，请保存设置。');
  };

  const addPresetProfile = (): void => {
    if (!settings) return;
    const profile = createProfile({
      name: '克制叙事',
      origin: 'preset',
      instructions: [
        '减少空泛形容，优先使用动作与可观察细节。',
        '对话保持短句，避免替人物解释情绪。',
      ],
      sampleVersionIds: [],
    });
    markDirty();
    setSettings({
      ...settings,
      activeStyleProfileId: profile.id,
      styleProfiles: [...settings.styleProfiles, profile],
    });
    setMessage('“克制叙事”已设为当前文风，请保存设置。');
  };

  const addLearnedProfile = (): void => {
    if (!settings) return;
    if (selectedSampleIds.length < 2) {
      setMessage('至少需要两份定稿，才能从正文学习稳定文风。');
      return;
    }
    const profile = createProfile({
      name: `正文学习 · ${new Date().toLocaleDateString('zh-CN')}`,
      origin: 'learned',
      instructions: ['参考所选定稿的用词、句法、对白与叙述习惯，并按当前场景灵活变化。'],
      sampleVersionIds: selectedSampleIds,
    });
    markDirty();
    setSettings({
      ...settings,
      activeStyleProfileId: profile.id,
      styleProfiles: [...settings.styleProfiles, profile],
    });
    setMessage(`已选取 ${selectedSampleIds.length} 份定稿作为学习样本，请保存设置。`);
  };

  const saveSceneSample = (): void => {
    if (!settings || !activeProfile || readOnly || pending !== null) return;
    const sceneType = sceneName.trim();
    const instructions = instructionLines(sceneInstructions).slice(0, 16);
    if (!sceneType || !instructions.length || selectedSampleIds.length < 2) {
      setMessage('请填写场景名称、至少一条写作说明，并选择至少两份相应定稿。');
      return;
    }
    const existing = activeProfile.sceneMappings.find((scene) => scene.sceneType === sceneType);
    if (existing) {
      setMessage('已有同名场景参考。请使用不同名称，原有样本与写作说明会保持不变。');
      return;
    }
    if (activeProfile.sceneMappings.length >= 32) {
      setMessage('当前档案已包含最多场景参考。');
      return;
    }
    const sceneMappings = [
      ...activeProfile.sceneMappings,
      {
        sceneType,
        instructions: [...instructions],
        sampleVersionIds: [...selectedSampleIds],
        targetMetrics: null,
      },
    ];
    markDirty();
    setStyleResult(null);
    setSettings({
      ...settings,
      styleProfiles: settings.styleProfiles.map((profile) =>
        profile.id === activeProfile.id ? { ...profile, sceneMappings } : profile,
      ),
    });
    setSceneName('');
    setSceneInstructions('');
    setMessage('场景参考已加入当前文风档案，请保存设置。');
  };

  const evaluateRecentStyle = async (): Promise<void> => {
    if (!settings?.activeStyleProfileId || !finalVersionIds.length || dirty) return;
    styleEvaluationRequest.current?.abort();
    const controller = new AbortController();
    styleEvaluationRequest.current = controller;
    setPending('evaluate');
    setStyleResult(null);
    const outcome = await bridge.longformAi.evaluateStyle(
      {
        projectId: project.projectId,
        profileId: settings.activeStyleProfileId,
        versionId: evaluationVersion || finalVersionIds.at(-1)!,
        ...(effectiveEvaluationScene ? { sceneType: effectiveEvaluationScene } : {}),
      },
      {
        mode: 'replace',
        laneKey: `longform-style-check:${project.projectId}`,
        signal: controller.signal,
      },
    );
    if (controller.signal.aborted) return;
    if (styleEvaluationRequest.current === controller) styleEvaluationRequest.current = null;
    setPending(null);
    if (outcome.state === 'success') {
      setStyleResult(outcome.data);
      setMessage(
        outcome.data.status === 'compared'
          ? '已对照样章，列出与样本范围不同的统计值。'
          : '当前档案没有足够正文样本。',
      );
    } else if (outcome.state === 'failure') {
      setMessage(`样章对照失败 · ${authorErrorSummary(outcome.error)}`);
    }
  };

  const updateTaskRoute = (
    taskType: TaskType,
    patch: Partial<LongformAiSettings['taskRoutes'][number]>,
  ): void => {
    if (!settings) return;
    const current = settings.taskRoutes.find((route) => route.taskType === taskType) ?? {
      taskType,
      primaryProviderId: null,
      fallbackProviderIds: [],
      minimumSupport: 'verified' as const,
    };
    const next = { ...current, ...patch };
    markDirty();
    setSettings({
      ...settings,
      taskRoutes: [...settings.taskRoutes.filter((route) => route.taskType !== taskType), next],
    });
  };

  const memoryCounts = memorySummary(digests);

  return (
    <section
      className="react-settings-form longform-ai-settings"
      data-settings-section="longform"
      data-unsaved={dirty ? 'true' : 'false'}
    >
      <header>
        <h2>{section === 'style' ? '文风档案' : '长篇创作'}</h2>
        {section === 'style' ? (
          <p>选择当前文风，保存参考样章与表达习惯。</p>
        ) : (
          <p>
            为“{project.name}
            ”整理已定稿正文的长期记忆，并按任务选择已有智能连接。正文、人物和设定仍是最终依据。
          </p>
        )}
      </header>
      {section === 'all' ? (
        <nav className="longform-section-links" aria-label="长篇创作分区">
          <a href="#writing-mode-title">写作模式</a>
          <a href="#longform-memory-title">长篇记忆</a>
          <a href="#longform-style-title">文风档案</a>
          <a href="#longform-routing-title">智能任务分配</a>
        </nav>
      ) : null}
      {readOnly ? (
        <p className="react-safety-banner">当前作品为只读模式，只能查看这些设置。</p>
      ) : null}
      <p aria-live="polite" className="react-operation-message" role="status">
        {message}
      </p>

      {section === 'all' && settings ? (
        <WebNovelSettings
          value={settings.webNovel}
          disabled={readOnly || pending !== null}
          onChange={(webNovel) => {
            markDirty();
            setSettings({ ...settings, webNovel });
          }}
        />
      ) : null}

      {section === 'all' ? (
        <section className="longform-ai-card" aria-labelledby="longform-memory-title">
          <div className="longform-ai-card__heading">
            <div>
              <h3 id="longform-memory-title">长篇记忆</h3>
              {!digestsLoaded ? (
                <p>
                  {pending === 'load'
                    ? '正在读取已定稿内容的记忆状态…'
                    : '记忆状态尚未读取，请核对上方提示。'}
                </p>
              ) : (
                <p>
                  已整理 {memoryCounts.chapters} 章、{memoryCounts.volumes} 卷
                  {memoryCounts.project ? '和全书脉络' : ''}；有 {memoryCounts.stale} 项等待更新。
                </p>
              )}
            </div>
            <button
              className="quiet-button"
              data-rebuild-longform-memory
              disabled={readOnly || pending !== null}
              type="button"
              onClick={() => void rebuildMemory()}
            >
              {pending === 'rebuild' ? '正在重建…' : '根据定稿重建'}
            </button>
          </div>
          {digests.length ? (
            <ul className="longform-memory-list">
              {digests.slice(0, 12).map((digest) => (
                <li key={digest.id}>
                  <span>
                    <strong>{memoryScopeLabel(digest.scopeType)}</strong>
                    <small>
                      {digest.sourceVersionIds.length} 个定稿来源 · {friendlyDate(digest.updatedAt)}
                    </small>
                  </span>
                  <em data-freshness={digest.freshness}>
                    {digest.freshness === 'fresh' ? '已更新' : '待更新'}
                  </em>
                  <details>
                    <summary>查看记忆内容与来源说明</summary>
                    <p>{digest.content || '当前范围没有可整理的正文。'}</p>
                    <small>本地根据定稿正文整理；生成时仍会回查正式人物、设定和连续性资料。</small>
                  </details>
                </li>
              ))}
            </ul>
          ) : digestsLoaded ? (
            <p className="longform-ai-empty">尚无长篇记忆。章节定稿后会自动整理，也可手动重建。</p>
          ) : null}
        </section>
      ) : null}

      <section className="longform-ai-card" aria-labelledby="longform-style-title">
        <div className="longform-ai-card__heading">
          <div>
            <h3 id="longform-style-title">文风档案</h3>
            <p>文风统计只做参考，不评价小说质量；不同场景应选用相应样本，不会阻止保存或定稿。</p>
          </div>
          <button
            className="quiet-button"
            disabled={
              !settings?.activeStyleProfileId ||
              !finalVersionIds.length ||
              pending !== null ||
              dirty
            }
            type="button"
            onClick={() => void evaluateRecentStyle()}
          >
            对照最近定稿
          </button>
        </div>
        <label>
          <span>当前文风</span>
          <select
            data-active-style-profile
            disabled={!settings || readOnly || pending !== null}
            value={settings?.activeStyleProfileId ?? ''}
            onChange={(event) => {
              if (!settings) return;
              markDirty();
              setEvaluationScene('');
              setStyleResult(null);
              setSettings({ ...settings, activeStyleProfileId: event.target.value || null });
            }}
          >
            <option value="">不指定</option>
            {settings?.styleProfiles.map((profile) => (
              <option key={profile.id} value={profile.id}>
                {profile.name} · {profileOriginLabel(profile.origin)}
              </option>
            ))}
          </select>
        </label>
        <div className="longform-ai-actions">
          <button
            className="quiet-button"
            disabled={!settings || readOnly || pending !== null}
            type="button"
            onClick={addPresetProfile}
          >
            使用“克制叙事”预设
          </button>
          <button
            className="quiet-button"
            disabled={!settings || readOnly || pending !== null}
            type="button"
            onClick={addLearnedProfile}
          >
            从已定稿正文学习
          </button>
        </div>
        <details>
          <summary>选择正文样本与场景参考</summary>
          <p>默认选取最近十二份定稿，可重新选择。检查版本不能同时作为自己的独立参考。</p>
          <label>
            <span>学习样本（最多二百份）</span>
            <select
              multiple
              size={Math.min(8, Math.max(2, finalSamples.length))}
              value={selectedSampleIds}
              disabled={readOnly || pending !== null}
              onChange={(event) => {
                setSampleSelection(
                  Array.from(event.target.selectedOptions, (option) => option.value).slice(0, 200),
                );
              }}
            >
              {finalSamples.map((sample) => (
                <option key={sample.id} value={sample.id}>
                  {sample.label}
                </option>
              ))}
            </select>
          </label>
          <p>
            已选择 {selectedSampleIds.length}{' '}
            份。点击“从已定稿正文学习”建立通用档案，或加入当前档案的指定场景。
          </p>
          <label>
            <span>场景名称</span>
            <input
              maxLength={120}
              value={sceneName}
              placeholder="例如：日常、战斗、悬疑"
              onChange={(event) => {
                markDirty();
                setSceneName(event.target.value);
              }}
              disabled={readOnly || pending !== null}
            />
          </label>
          <label>
            <span>场景写作说明（每行一条）</span>
            <textarea
              maxLength={4000}
              value={sceneInstructions}
              onChange={(event) => {
                markDirty();
                setSceneInstructions(event.target.value);
              }}
              disabled={readOnly || pending !== null}
            />
          </label>
          <button
            className="quiet-button"
            type="button"
            onClick={saveSceneSample}
            disabled={!activeProfile || readOnly || pending !== null}
          >
            加入当前档案的场景参考
          </button>
          {activeProfile?.sceneMappings.map((scene, index) => (
            <p key={`${scene.sceneType}:${index}`}>
              {scene.sceneType} · {scene.sampleVersionIds?.length ?? 0} 份样本 ·{' '}
              {scene.instructions.join('；')}
            </p>
          ))}
          <label>
            <span>检查哪份定稿</span>
            <select
              value={evaluationVersion}
              onChange={(event) => {
                setEvaluationVersion(event.target.value);
                setStyleResult(null);
              }}
              disabled={pending !== null}
            >
              <option value="">最近定稿</option>
              {finalSamples.map((sample) => (
                <option key={sample.id} value={sample.id}>
                  {sample.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>比较场景</span>
            <select
              value={effectiveEvaluationScene}
              onChange={(event) => {
                setEvaluationScene(event.target.value);
                setStyleResult(null);
              }}
              disabled={pending !== null}
            >
              <option value="">通用参考</option>
              {evaluationScenes.map((scene) => (
                <option key={scene} value={scene}>
                  {scene}
                </option>
              ))}
            </select>
          </label>
          {dirty ? <p>保存档案后即可对照正文。</p> : null}
        </details>
        {styleResult ? (
          <div aria-label="文风统计结果">
            {styleResult.referenceSampleCount !== undefined ? (
              <p>独立参考样本：{styleResult.referenceSampleCount} 份</p>
            ) : null}
            {styleResult.insufficientReason ? (
              <p>{styleInsufficientReason(styleResult.insufficientReason)}</p>
            ) : null}
            {styleResult.deviations.length ? (
              <ul>
                {styleResult.deviations.map((entry) => (
                  <li key={entry.metric}>
                    {styleMetricLabel(entry.metric)} · 本稿 {styleResult.measured[entry.metric]}
                    ，样本均值 {styleResult.target?.[entry.metric]}
                  </li>
                ))}
              </ul>
            ) : null}
            <p>
              词语、代词、重复片段等仅是统计线索；人物口吻、视角是否合理及文学表现仍由作者判断。
            </p>
          </div>
        ) : null}
        {settings?.styleProfiles.length ? (
          <ul className="longform-style-list">
            {settings.styleProfiles.map((profile) => (
              <li key={profile.id}>
                <span>
                  <strong>{profile.name}</strong>
                  <small>
                    {profileOriginLabel(profile.origin)}
                    {profile.sampleVersionIds.length
                      ? ` · ${profile.sampleVersionIds.length} 个正文样本`
                      : ''}
                  </small>
                </span>
                <p>{profile.instructions.join('；')}</p>
                <button
                  className="text-button"
                  disabled={readOnly || pending !== null}
                  type="button"
                  onClick={() => {
                    markDirty();
                    setSettings({
                      ...settings,
                      activeStyleProfileId:
                        settings.activeStyleProfileId === profile.id
                          ? null
                          : settings.activeStyleProfileId,
                      styleProfiles: settings.styleProfiles.filter(
                        (item) => item.id !== profile.id,
                      ),
                    });
                    setMessage('文风档案已从草稿中移除，请保存设置。');
                  }}
                >
                  移除
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <form className="longform-style-form" onSubmit={addManualProfile}>
          <label>
            <span>新建手动文风档案</span>
            <input
              maxLength={120}
              placeholder="例如：冷峻第三人称"
              value={profileName}
              onChange={(event) => {
                markDirty();
                setProfileName(event.target.value);
              }}
            />
          </label>
          <label>
            <span>写作说明（每行一条）</span>
            <textarea
              maxLength={4000}
              placeholder={'减少解释性心理描写\n冲突场景优先短句'}
              value={profileInstructions}
              onChange={(event) => {
                markDirty();
                setProfileInstructions(event.target.value);
              }}
            />
          </label>
          <button
            className="quiet-button"
            disabled={!settings || readOnly || pending !== null}
            type="submit"
          >
            加入文风档案
          </button>
        </form>
      </section>

      {section === 'all' ? (
        <section className="longform-ai-card" aria-labelledby="longform-routing-title">
          <h3 id="longform-routing-title">智能任务分配</h3>
          <p>只会选择已保存凭据的连接；当前模型不支持本次生成指令时，才按顺序回退。</p>
          {!credentialProviders.length ? (
            <p className="longform-ai-empty">
              还没有可用连接。请先到“智能连接”保存凭据并完成测试。
            </p>
          ) : null}
          <div className="longform-route-list">
            {TASK_TYPES.map((taskType) => {
              const route = settings?.taskRoutes.find((item) => item.taskType === taskType);
              return (
                <fieldset key={taskType}>
                  <legend>{taskTypeLabel(taskType)}</legend>
                  <label>
                    <span>首选连接</span>
                    <select
                      disabled={!settings || readOnly || pending !== null}
                      value={route?.primaryProviderId ?? ''}
                      onChange={(event) =>
                        updateTaskRoute(taskType, {
                          primaryProviderId: event.target.value || null,
                          fallbackProviderIds: (route?.fallbackProviderIds ?? []).filter(
                            (id) => id !== event.target.value,
                          ),
                        })
                      }
                    >
                      <option value="">自动选择</option>
                      {credentialProviders.map((provider) => (
                        <option key={provider.id} value={provider.id}>
                          {provider.name} · {provider.model}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    <span>回退连接</span>
                    <select
                      disabled={!settings || readOnly || pending !== null}
                      value={route?.fallbackProviderIds[0] ?? ''}
                      onChange={(event) =>
                        updateTaskRoute(taskType, {
                          fallbackProviderIds: event.target.value ? [event.target.value] : [],
                        })
                      }
                    >
                      <option value="">不指定</option>
                      {credentialProviders
                        .filter((provider) => provider.id !== route?.primaryProviderId)
                        .map((provider) => (
                          <option key={provider.id} value={provider.id}>
                            {provider.name} · {provider.model}
                          </option>
                        ))}
                    </select>
                  </label>
                  <label>
                    <span>最低适配程度</span>
                    <select
                      disabled={!settings || readOnly || pending !== null}
                      value={route?.minimumSupport ?? 'verified'}
                      onChange={(event) =>
                        updateTaskRoute(taskType, {
                          minimumSupport: event.target.value as
                            'verified' | 'limited' | 'unverified',
                        })
                      }
                    >
                      <option value="verified">完整适配</option>
                      <option value="limited">允许有限适配</option>
                      <option value="unverified">允许尚未验证</option>
                    </select>
                  </label>
                  <TaskGenerationSettings
                    taskType={taskType}
                    parameters={route?.parameters}
                    provider={credentialProviders.find(
                      (provider) => provider.id === route?.primaryProviderId,
                    )}
                    disabled={!settings || readOnly || pending !== null}
                    onChange={(parameters) => updateTaskRoute(taskType, { parameters })}
                  />
                </fieldset>
              );
            })}
          </div>
        </section>
      ) : null}

      <footer>
        <button
          className="primary-button"
          data-save-longform-settings
          disabled={!settings || readOnly || pending !== null}
          type="button"
          onClick={() => void saveSettings()}
        >
          {pending === 'save' ? '正在保存…' : section === 'style' ? '保存文风' : '保存长篇创作设置'}
        </button>
      </footer>
    </section>
  );
}

function createProfile(input: {
  readonly name: string;
  readonly origin: StyleProfile['origin'];
  readonly instructions: readonly string[];
  readonly sampleVersionIds: readonly string[];
}): StyleProfile {
  return {
    id: globalThis.crypto.randomUUID(),
    name: input.name,
    origin: input.origin,
    instructions: [...input.instructions],
    sampleVersionIds: [...input.sampleVersionIds],
    targetMetrics: null,
    sceneMappings: [],
  };
}

function instructionLines(value: string): readonly string[] {
  return value
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 32);
}

function memorySummary(digests: readonly StoryDigest[]) {
  return {
    chapters: digests.filter((digest) => digest.scopeType === 'chapter').length,
    volumes: digests.filter((digest) => digest.scopeType === 'volume').length,
    project: digests.some((digest) => digest.scopeType === 'project'),
    stale: digests.filter((digest) => digest.freshness === 'stale').length,
  };
}

function memoryScopeLabel(scopeType: StoryDigest['scopeType']): string {
  if (scopeType === 'chapter') return '章节记忆';
  if (scopeType === 'volume') return '本卷记忆';
  return '全书记忆';
}

function profileOriginLabel(origin: StyleProfile['origin']): string {
  if (origin === 'learned') return '正文学习';
  if (origin === 'preset') return '内置预设';
  return '手动配置';
}

function taskTypeLabel(taskType: TaskType): string {
  return {
    skeleton: '规划这一章',
    chapter: '生成这一章',
    rewrite: '改写选中内容',
    merge: '融合建议稿',
    validate: '智能检查',
    state_extract: '提取故事状态',
    idea_explore: '探索创作方向',
    journal_summarize: '写作复盘',
  }[taskType];
}

function friendlyDate(value: string): string {
  return new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium' }).format(new Date(value));
}

function styleMetricLabel(metric: StyleDeviation['deviations'][number]['metric']): string {
  return {
    averageSentenceCharacters: '平均句长',
    averageParagraphCharacters: '平均段长',
    dialogueRatio: '对白占比',
    shortSentenceRatio: '短句比例',
    sentenceLengthVariation: '句长变化',
    pausePunctuationRatio: '停顿标点密度',
    questionExclamationRatio: '疑问感叹标点',
    firstPersonMarkerRatio: '叙述中第一人称标记',
    thirdPersonMarkerRatio: '叙述中第三人称标记',
    connectiveMarkerRatio: '连接词密度',
    modalParticleRatio: '语气词密度',
    dialogueAttributionRatio: '对白引述词比例',
    repeatedPhraseRatio: '重复短语比例',
  }[metric];
}

function styleInsufficientReason(
  reason: NonNullable<StyleDeviation['insufficientReason']>,
): string {
  return {
    short_text: '检查文本过短，暂不判断差异。',
    independent_samples: '至少需要两份其他章节的足量样本。相同正文或本章历史版本不充当独立样本。',
    scene_samples: '所选场景缺少独立的足量样本。不会以其他场景替代。',
    no_target: '当前档案只有写作说明，没有可比较的统计参考。',
  }[reason];
}
