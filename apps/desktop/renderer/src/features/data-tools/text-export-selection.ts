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

export function splitPosition(text: string) {
  const middle = Math.floor(text.length / 2);
  const segments = new Intl.Segmenter('zh', { granularity: 'grapheme' }).segment(text);
  let best = 0;
  let distance = Infinity;
  const first = text.length - text.trimStart().length;
  const last = text.trimEnd().length;
  for (const { index } of segments) {
    if (index <= first || index >= last) continue;
    const delta = Math.abs(index - middle);
    const score =
      delta +
      (/[。！？!?；…」”]/u.test(text[index - 1]!) ? 0 : Math.min(60, Math.floor(text.length / 6)));
    if (score < distance) {
      best = index;
      distance = score;
    }
    if (index > middle && delta >= distance) break;
  }
  return best;
}

export function batchFileName(name: string, suffix: string) {
  const base = name
    .trim()
    .replace(/\.(?:txt|md|markdown|docx|epub|html)$/iu, '')
    .replace(/-分批\d{3,}$/u, '');
  return (base || '作品定稿') + suffix;
}
