import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';

import type { EntityType } from '@worldforge/contracts';

import type { RendererBridgeAdapter } from '../../bridge/renderer-bridge-adapter.js';
import { useBridgeCommand, useBridgeQuery } from '../../bridge/use-bridge-resource.js';
import { authorErrorSummary } from '../../presentation/author-error-message.js';
import { authorJsonValue } from '../../presentation/author-value-format.js';
import { authorConfirm, authorConfirmName } from '../../runtime/author-dialog.js';
import {
  confirmRegisteredUnsavedChanges,
  useUnsavedChangesGuard,
} from '../../runtime/unsaved-changes.js';
import {
  authorFactLabel,
  COMMON_FACT_FIELDS,
  parseAuthorValue,
  recordStatusLabel,
  type AuthorValueType,
} from './canon-author-fields.js';
import type { AuthorNavigationTarget } from '../../shell/navigation-target.js';
import { EntityReferences } from './entity-references.js';
import { lineValues } from './canon-panel-shared.js';

const ENTITY_TYPE_OPTIONS: readonly { readonly value: EntityType; readonly label: string }[] = [
  { value: 'character', label: '人物' },
  { value: 'location', label: '地点' },
  { value: 'faction', label: '组织与阵营' },
  { value: 'item', label: '物品' },
  { value: 'ability', label: '能力' },
  { value: 'rule', label: '世界规则' },
  { value: 'event', label: '重要事件' },
  { value: 'custom', label: '其他' },
];

function entityTypeLabel(type: EntityType): string {
  return ENTITY_TYPE_OPTIONS.find((option) => option.value === type)?.label ?? type;
}

export function EntityCanonPanel({
  bridge,
  projectId,
  readOnly,
  selectedEntityId,
  onNavigate,
  entityTypeFilter,
}: {
  readonly bridge: RendererBridgeAdapter;
  readonly projectId: string;
  readonly readOnly: boolean;
  readonly onNavigate?: (target: AuthorNavigationTarget) => void;
  readonly selectedEntityId?: string | null;
  readonly entityTypeFilter?: EntityType;
}) {
  const load = useCallback(
    () => bridge.canon.list({ projectId, includeArchived: true }, { mode: 'replace' }),
    [bridge, projectId],
  );
  const resource = useBridgeQuery(`canon:${projectId}`, load);
  const visibleEntities = useMemo(
    () =>
      resource.data?.entities.filter(
        (entity) => !entityTypeFilter || entity.entityType === entityTypeFilter,
      ) ?? [],
    [entityTypeFilter, resource.data],
  );
  const libraryTitle =
    entityTypeFilter === 'character'
      ? '角色库'
      : entityTypeFilter === 'location'
        ? '地点设定'
        : '人物与世界';
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [newEntity, setNewEntity] = useState(false);
  const appliedNavigationSelection = useRef<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const command = useBridgeCommand(resource.refresh);
  const entityUnsaved = useUnsavedChangesGuard('设定条目');
  const factUnsaved = useUnsavedChangesGuard('设定事实');
  const selected = visibleEntities.find((entity) => entity.id === selectedId) ?? null;

  const confirmEditorDiscard = async (action: string): Promise<boolean> => {
    if (!entityUnsaved.dirty && !factUnsaved.dirty) return true;
    if (!(await confirmRegisteredUnsavedChanges(action))) {
      setNotice('已保留当前设定的未保存修改。');
      return false;
    }
    entityUnsaved.clearDirty();
    factUnsaved.clearDirty();
    return true;
  };

  useEffect(() => {
    if (!selectedEntityId) appliedNavigationSelection.current = null;
    if (
      selectedEntityId &&
      appliedNavigationSelection.current !== selectedEntityId &&
      visibleEntities.some((entity) => entity.id === selectedEntityId)
    ) {
      appliedNavigationSelection.current = selectedEntityId;
      setSelectedId(selectedEntityId);
      setNewEntity(false);
      return;
    }
    if (!newEntity && !visibleEntities.some((entity) => entity.id === selectedId)) {
      setSelectedId(visibleEntities[0]?.id ?? null);
    }
  }, [newEntity, selectedEntityId, selectedId, visibleEntities]);

  const selectEntity = async (nextEntityId: string | null): Promise<void> => {
    if (!newEntity && nextEntityId === selectedId) return;
    if (!(await confirmEditorDiscard('切换设定条目'))) return;
    setNewEntity(false);
    setSelectedId(nextEntityId);
  };

  const saveEntity = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const fields = {
      entityType: entityTypeFilter ?? (String(values.get('entityType')) as EntityType),
      name: String(values.get('name') ?? ''),
      aliases: lineValues(values.get('aliases')),
      summary: String(values.get('summary') ?? ''),
    };
    const result =
      selected && !newEntity
        ? await command.run(() =>
            bridge.canon.update({
              projectId,
              authority: 'author',
              entityId: selected.id,
              patch: fields,
            }),
          )
        : await command.run(() =>
            bridge.canon.create({ projectId, authority: 'author', ...fields }),
          );
    if (result) {
      entityUnsaved.clearDirty();
      const match = result.entities.find(
        (entity) => entity.name === fields.name && entity.entityType === fields.entityType,
      );
      setSelectedId(match?.id ?? null);
      setNewEntity(false);
      setNotice('设定条目已写入作品数据库。');
    }
  };

  const setFact = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (!selected) return;
    const values = new FormData(event.currentTarget);
    const selectedFactKey = String(values.get('factKey') ?? '');
    const factKey =
      selectedFactKey === 'custom'
        ? String(values.get('customFactKey') ?? '').trim()
        : selectedFactKey;
    if (!factKey) {
      setNotice('请填写自定义事实名称。');
      return;
    }
    let value: Parameters<RendererBridgeAdapter['canon']['setFact']>[0]['value'];
    try {
      value = parseAuthorValue(
        String(values.get('valueType') ?? 'text') as AuthorValueType,
        String(values.get('value') ?? ''),
      ) as typeof value;
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '事实值格式不正确。');
      return;
    }
    const result = await command.run(() =>
      bridge.canon.setFact({
        projectId,
        authority: 'author',
        entityId: selected.id,
        factKey,
        value,
        description: String(values.get('description') ?? ''),
        sourceType: 'author',
        sourceId: null,
      }),
    );
    if (result) {
      factUnsaved.clearDirty();
      event.currentTarget.reset();
      setNotice('静态事实已确认；同一事实键的旧值保留为历史记录。');
    }
  };

  const archive = async (): Promise<void> => {
    if (!selected || !(await authorConfirm({ title: `归档“${selected.name}”？` }))) return;
    const result = await command.run(() =>
      bridge.canon.archive({ projectId, authority: 'author', entityId: selected.id }),
    );
    if (result) setNotice('设定条目已归档；永久删除仍需通过引用预览与名称确认。');
  };

  const remove = async (): Promise<void> => {
    if (!selected || selected.status !== 'archived') return;
    const preview = await command.run(() =>
      bridge.canon.previewDelete({ projectId, entityId: selected.id }),
    );
    if (!preview) return;
    if (!preview.canDelete) {
      setNotice(`禁止删除：${preview.blockers.join('；')}`);
      return;
    }
    const confirmed = await authorConfirmName({
      title: '确认永久删除设定条目',
      message: '此操作不可撤销；必须输入完整名称才能继续。',
      expectedName: selected.name,
      confirmLabel: '永久删除',
      danger: true,
    });
    if (!confirmed) {
      setNotice('名称确认不匹配，已取消永久删除。');
      return;
    }
    const result = await command.run(() =>
      bridge.canon.delete({
        projectId,
        authority: 'author',
        entityId: selected.id,
        confirmName: selected.name,
      }),
    );
    if (result) {
      entityUnsaved.clearDirty();
      factUnsaved.clearDirty();
      setSelectedId(null);
      setNotice('设定条目已永久删除。');
    }
  };

  return (
    <div className="canon-grid">
      <aside className="feature-card canon-library">
        <div className="feature-card__heading">
          <h2>{libraryTitle}</h2>
          <button
            className="primary-button"
            data-new-entity
            disabled={readOnly}
            type="button"
            onClick={() =>
              void (async () => {
                if (!(await confirmEditorDiscard('新建设定条目'))) return;
                setNewEntity(true);
                setSelectedId(null);
              })()
            }
          >
            新建
          </button>
        </div>
        <label>
          选择设定条目
          <select
            data-canon-entity-select
            value={selectedId ?? ''}
            onChange={(event) => void selectEntity(event.target.value || null)}
          >
            <option value="">未选择</option>
            {visibleEntities.map((entity) => (
              <option key={entity.id} value={entity.id}>
                {entity.name} · {entityTypeLabel(entity.entityType)}
                {entity.status === 'archived' ? ' · 已归档' : ''}
              </option>
            ))}
          </select>
        </label>
        {visibleEntities.length ? (
          <ul className="canon-library-list" aria-label={`${libraryTitle}目录`}>
            {visibleEntities.map((entity) => (
              <li key={entity.id}>
                <button
                  type="button"
                  aria-current={!newEntity && selectedId === entity.id ? 'true' : undefined}
                  data-canon-select-item={entity.id}
                  onClick={() => void selectEntity(entity.id)}
                >
                  <strong>{entity.name}</strong>
                  <span>
                    {entityTypeLabel(entity.entityType)}
                    {entity.status === 'archived' ? ' · 已归档' : ''}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <p className="feature-status" data-canon-status role="status">
          {command.error
            ? `${command.error.message} · ${authorErrorSummary(command.error)}`
            : notice
              ? notice
              : resource.error
                ? `读取失败：${authorErrorSummary(resource.error)}`
                : resource.state === 'success'
                  ? `已载入 ${visibleEntities.length} 项设定`
                  : resource.state === 'cancelled'
                    ? '读取已取消。'
                    : '正在读取人物与设定…'}
        </p>
        {resource.error || resource.state === 'cancelled' ? (
          <button type="button" onClick={() => void resource.refresh()}>
            重新读取
          </button>
        ) : null}
      </aside>
      <section className="feature-card canon-editor" aria-label="设定编辑">
        <h2 data-canon-entity-mode>
          {newEntity ? '新建设定条目' : selected ? `编辑：${selected.name}` : '选择一个设定条目'}
        </h2>
        {newEntity || selected ? (
          <form
            className="stacked-form"
            data-canon-entity-form
            data-unsaved={entityUnsaved.dirty ? 'true' : 'false'}
            key={newEntity ? 'new' : selected?.id}
            onChange={entityUnsaved.markDirty}
            onSubmit={(event) => void saveEntity(event)}
          >
            <label>
              类型
              <select
                name="entityType"
                defaultValue={selected?.entityType ?? entityTypeFilter ?? 'character'}
                disabled={Boolean(entityTypeFilter)}
              >
                {ENTITY_TYPE_OPTIONS.filter(
                  (type) => !entityTypeFilter || type.value === entityTypeFilter,
                ).map((type) => (
                  <option key={type.value} value={type.value}>
                    {type.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              名称
              <input name="name" defaultValue={selected?.name ?? ''} required />
            </label>
            <label>
              别名（每行一个）
              <textarea name="aliases" defaultValue={selected?.aliases.join('\n') ?? ''} />
            </label>
            <label>
              摘要
              <textarea name="summary" defaultValue={selected?.summary ?? ''} />
            </label>
            <div className="inline-actions">
              <button
                className="primary-button"
                data-canon-write
                disabled={readOnly || command.pending}
                type="submit"
              >
                保存设定条目
              </button>
              {selected ? (
                <button
                  data-archive-entity
                  disabled={readOnly || command.pending || selected.status === 'archived'}
                  type="button"
                  onClick={() => void archive()}
                >
                  归档
                </button>
              ) : null}
              {selected ? (
                <button
                  data-delete-entity
                  disabled={readOnly || command.pending || selected.status !== 'archived'}
                  type="button"
                  onClick={() => void remove()}
                >
                  永久删除
                </button>
              ) : null}
            </div>
          </form>
        ) : (
          <p className="canon-editor-empty">
            从人物与世界中选一项继续完善，或新建人物、地点和规则。
          </p>
        )}
      </section>
      <aside className="feature-card canon-facts">
        {selected && !newEntity && onNavigate && (
          <EntityReferences
            key={JSON.stringify([projectId, selected.id, selected.name, selected.aliases])}
            bridge={bridge}
            projectId={projectId}
            entity={selected}
            onNavigate={onNavigate}
          />
        )}
        <h2>已确认事实</h2>
        <div data-canon-fact-list>
          {selected?.facts.length ? (
            selected.facts.map((fact) => (
              <article className="feature-row" key={fact.id}>
                <div>
                  <strong>{authorFactLabel(fact.factKey)}</strong>
                  <span>
                    {recordStatusLabel(fact.status)} · {authorJsonValue(fact.value)}
                  </span>
                </div>
                <p>{fact.description}</p>
              </article>
            ))
          ) : (
            <p>暂无事实。</p>
          )}
        </div>
        {selected ? (
          <form
            className="stacked-form"
            data-canon-fact-form
            data-unsaved={factUnsaved.dirty ? 'true' : 'false'}
            onChange={factUnsaved.markDirty}
            onSubmit={(event) => void setFact(event)}
          >
            <label>
              事实类型
              <select name="factKey" defaultValue="appearance">
                {COMMON_FACT_FIELDS.map((field) => (
                  <option key={field.key} value={field.key}>
                    {field.label}
                  </option>
                ))}
                <option value="custom">其他自定义事实</option>
              </select>
            </label>
            <label>
              内容形式
              <select name="valueType" defaultValue="text">
                <option value="text">文字</option>
                <option value="number">数字</option>
                <option value="boolean">是 / 否</option>
                <option value="list">多项内容</option>
                <option value="json">原始JSON（高级）</option>
              </select>
            </label>
            <label>
              内容
              <textarea name="value" placeholder="多项内容可用换行或顿号分隔" required />
            </label>
            <details>
              <summary>高级自定义字段</summary>
              <label>
                自定义事实名称
                <input name="customFactKey" />
              </label>
              <p>复杂结构请选择上方“原始JSON（高级）”，普通作者无需使用。</p>
            </details>
            <label>
              说明
              <textarea name="description" />
            </label>
            <button
              className="primary-button"
              data-canon-write
              disabled={readOnly || command.pending}
              type="submit"
            >
              确认事实
            </button>
          </form>
        ) : null}
      </aside>
    </div>
  );
}
