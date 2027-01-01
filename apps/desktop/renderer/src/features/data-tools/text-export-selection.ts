export interface ExportVersionChoice {
  readonly versionId: string;
  readonly finalized: boolean;
}

export function finalizedVersionIds(versions: readonly ExportVersionChoice[]): string[] {
  return versions.filter((version) => version.finalized).map((version) => version.versionId);
}

export function selectedAllFinalized(
  selected: ReadonlySet<string>,
  versions: readonly ExportVersionChoice[],
): boolean {
  const finalized = new Set(finalizedVersionIds(versions));
  return (
    finalized.size > 0 &&
    selected.size === finalized.size &&
    [...selected].every((versionId) => finalized.has(versionId))
  );
}

export function wholeBookExportLabel(
  selected: ReadonlySet<string>,
  versions: readonly ExportVersionChoice[],
): string {
  return selectedAllFinalized(selected, versions)
    ? `选择目录并导出 ${selected.size} 章定稿`
    : '选择目录并导出所选版本';
}

export function finalBatches(ids: readonly string[]) {
  if (ids.length <= 1000) return [];
  return Array.from({ length: Math.ceil(ids.length / 1000) }, (_, index) => {
    const start = index * 1000;
    const batch = ids.slice(start, start + 1000);
    return {
      ids: batch,
      label: '第 ' + (index + 1) + ' 批 · ' + batch.length + ' 章',
      suffix: '-分批' + String(index + 1).padStart(3, '0'),
    };
  });
}

export function batchFileName(name: string, suffix: string) {
  const base = name
    .trim()
    .replace(/\.(?:txt|md|markdown|docx|epub|html)$/iu, '')
    .replace(/-分批\d{3,}$/u, '');
  return (base || '作品定稿') + suffix;
}
