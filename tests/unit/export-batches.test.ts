import { expect, it } from 'vitest';
import {
  finalBatches,
  batchFileName,
} from '../../apps/desktop/renderer/src/features/data-tools/text-export-selection.js';

it('按目录顺序无遗漏地拆分超长篇定稿，刚好整批不多拆', () => {
  const ids = Array.from({ length: 2001 }, (_, i) => String(i));
  expect(finalBatches(ids.slice(0, 1000))).toEqual([]);
  expect(finalBatches(ids.slice(0, 2000))).toHaveLength(2);
  const batches = finalBatches(ids);
  expect(batches.flatMap((b) => b.ids)).toEqual(ids);
  expect(batches[2]).toMatchObject({ label: '第 3 批 · 1 章', suffix: '-分批003' });
  expect(batchFileName(batchFileName('江南.txt', '-分批001'), '-分批002')).toBe('江南-分批002');
  expect(batchFileName('  ', '-分批003')).toBe('作品定稿-分批003');
});
