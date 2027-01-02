import { useState } from 'react';
import type {
  AppSettingsUpdate,
  ExportVersionCatalog,
  ProjectPreference,
} from '@worldforge/contracts';
import {
  finalBatches,
  batchFileName,
  finalizedVersionIds,
  selectedAllFinalized,
} from './text-export-selection.js';

type Presets = NonNullable<ProjectPreference['publicationPresets']>;
type Preset = Presets[number];

export function resolvePreset(preset: Preset, catalog: ExportVersionCatalog) {
  const current = new Set(catalog.versions.map((v) => v.versionId));
  const missing = preset.versionIds.filter((id) => !current.has(id)).length;
  if (!preset.followFinals && missing)
    return {
      ids: [],
      notice: '原选范围有 ' + missing + ' 个版本不可用。已保留当前选择，请重新核对。',
    };
  const ids = preset.followFinals ? finalizedVersionIds(catalog.versions) : preset.versionIds;
  if (preset.followFinals && ids.length > 1000) {
    const batches = finalBatches(ids);
    return {
      ids: batches[0]!.ids,
      notice: '最新定稿已分为 ' + batches.length + ' 批，仅载入首批。请逐批核对并导出。',
      suffix: batches[0]!.suffix,
    };
  }
  if (!ids.length || ids.length > 1000)
    return { ids: [], notice: '当前定稿数量不在 1 至 1000 之间，请手动分批选择。' };
  const old = new Set(preset.versionIds);
  const changed = ids.length !== old.size || ids.some((id) => !old.has(id));
  return {
    ids,
    notice: changed
      ? '定稿范围或版本已变化，已按最新定稿选择。请核对预览。'
      : '已载入模板，请核对选章和预览后再导出。',
  };
}

export function PublicationPresets({
  presets,
  catalog,
  format,
  fileName,
  selected,
  ready,
  disabled,
  save,
  apply,
}: {
  presets: Presets;
  catalog: ExportVersionCatalog;
  format: Preset['format'];
  fileName: string;
  selected: ReadonlySet<string>;
  ready: boolean;
  disabled: boolean;
  save: (input: AppSettingsUpdate) => Promise<boolean>;
  apply: (preset: Preset, ids: string[]) => void;
}) {
  const [name, setName] = useState('');
  const [follow, setFollow] = useState(false);
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState(false);
  const all = selectedAllFinalized(selected, catalog.versions);
  const exists = presets.some((p) => p.name === name.trim());
  const savePresets = async (next: Presets) => {
    if (pending || disabled) return;
    setPending(true);
    try {
      const ok = await save({
        projectPreference: { projectId: catalog.projectId, publicationPresets: next },
      });
      setNotice(ok ? '已更新本机模板。' : '未保存，请核对文件名和选择范围。');
      if (ok) setName('');
    } catch {
      setNotice('保存失败，请重试。');
    } finally {
      setPending(false);
    }
  };
  return (
    <details className="feature-card">
      <summary>本作品的交稿模板（{presets.length}/8）</summary>
      <p>保留格式、文件名和版本选择，不保存正文或导出路径。默认固定版本，加载不会自动导出。</p>
      {presets.map((p) => (
        <div className="inline-actions" key={p.name}>
          <button
            type="button"
            disabled={disabled || pending}
            onClick={() => {
              const resolved = resolvePreset(p, catalog);
              if (resolved.ids.length)
                apply(
                  resolved.suffix
                    ? { ...p, fileName: batchFileName(p.fileName, resolved.suffix) }
                    : p,
                  resolved.ids,
                );
              setNotice(resolved.notice);
            }}
          >
            {p.name} · {p.format.toUpperCase()} ·{' '}
            {p.followFinals ? '跟随全部定稿' : '固定 ' + p.versionIds.length + ' 版'}
          </button>
          <button
            type="button"
            disabled={pending || disabled}
            aria-label={'移除模板' + p.name}
            onClick={() => void savePresets(presets.filter((item) => item.name !== p.name))}
          >
            移除模板
          </button>
        </div>
      ))}
      <label>
        新模板名称
        <input
          maxLength={48}
          value={name}
          onChange={(event) => setName(event.currentTarget.value)}
          placeholder="如：编辑审稿"
        />
      </label>
      <label>
        <input
          type="checkbox"
          disabled={!all}
          checked={all && follow}
          onChange={(event) => setFollow(event.currentTarget.checked)}
        />
        每次使用最新的全部定稿（需先全选定稿）
      </label>
      <button
        type="button"
        disabled={
          disabled ||
          pending ||
          !ready ||
          !name.trim() ||
          exists ||
          !fileName.trim() ||
          presets.length >= 8
        }
        onClick={() =>
          void savePresets([
            ...presets,
            {
              name: name.trim(),
              fileName,
              format,
              followFinals: all && follow,
              versionIds: [...selected],
            },
          ])
        }
      >
        保存当前交稿配置
      </button>
      {exists && <p>已有同名模板，请换一个名称。</p>}
      <p role="status">{notice}</p>
    </details>
  );
}
