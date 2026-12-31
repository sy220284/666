import { describe, expect, it } from 'vitest';

import {
  buildDraftPatchOperations,
  createWorldforgeEditorExtensions,
  createWorldforgeEditorSchema,
  EditorState,
  calculateWritingStatistics,
  type DraftSnapshotEditorBlock,
  type PersistedEditorBlock,
  type DraftEditorPatchOperation,
} from '../../packages/editor-core/src/index.js';
import { contractInput } from '../testkit/strict-test-doubles.js';

let seed = 713;
function random(max: number): number {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return (seed >>> 8) % max;
}
function shuffle<T>(items: T[]): T[] {
  for (let i = items.length - 1; i > 0; i -= 1) {
    const j = random(i + 1);
    [items[i], items[j]] = [items[j]!, items[i]!];
  }
  return items;
}
function entry(id: string, locked = false): PersistedEditorBlock {
  return {
    logicalBlockId: id,
    blockType: 'paragraph',
    text: id,
    attributes: {},
    source: 'manual',
    locked,
    contentHash: 'hash-' + id,
  };
}
function snapshot(
  id: string | null,
  client: string,
  text: string,
  locked = false,
): DraftSnapshotEditorBlock {
  return {
    logicalBlockId: id,
    clientBlockId: client,
    blockType: 'paragraph',
    text,
    attributes: {},
    locked,
  };
}
function reference(
  persisted: PersistedEditorBlock[],
  current: DraftSnapshotEditorBlock[],
): DraftEditorPatchOperation[] {
  const ids = new Set(persisted.map((item) => item.logicalBlockId));
  const retained = (item: DraftSnapshotEditorBlock) =>
    item.logicalBlockId !== null && ids.has(item.logicalBlockId);
  const previous = new Map(persisted.map((item) => [item.logicalBlockId, item]));
  const currentById = new Map(current.filter(retained).map((item) => [item.logicalBlockId, item]));
  const operations: DraftEditorPatchOperation[] = [];
  for (const p of persisted) {
    if (p.locked && currentById.get(p.logicalBlockId)?.locked === false)
      operations.push({
        type: 'set-lock',
        logicalBlockId: p.logicalBlockId,
        expectedHash: p.contentHash!,
        locked: false,
      });
  }
  for (const p of persisted) {
    if (!currentById.has(p.logicalBlockId))
      operations.push({
        type: 'delete',
        logicalBlockId: p.logicalBlockId,
        expectedHash: p.contentHash!,
      });
  }
  const order = persisted
    .filter((p) => currentById.has(p.logicalBlockId))
    .map((p) => p.logicalBlockId);
  const desired = current.filter(retained).map((p) => p.logicalBlockId!);
  for (const [i, id] of desired.entries()) {
    const j = order.indexOf(id);
    if (i === j) continue;
    order.splice(j, 1);
    order.splice(i, 0, id);
    operations.push({
      type: 'move',
      logicalBlockId: id,
      expectedHash: previous.get(id)!.contentHash!,
      afterLogicalBlockId: desired[i - 1] ?? null,
    });
  }
  for (let i = current.length - 1; i >= 0; i -= 1) {
    const p = current[i]!;
    if (retained(p)) continue;
    const anchor = current.slice(0, i).filter(retained).at(-1);
    operations.push({
      type: 'insert',
      clientBlockId: p.clientBlockId,
      afterLogicalBlockId: anchor?.logicalBlockId ?? null,
      block: { blockType: p.blockType, content: p.text, attributes: p.attributes },
    });
  }
  for (const p of current.filter(retained)) {
    const old = previous.get(p.logicalBlockId!)!;
    if (p.text !== old.text)
      operations.push({
        type: 'update',
        logicalBlockId: old.logicalBlockId,
        expectedHash: old.contentHash!,
        content: p.text,
      });
  }
  for (const p of persisted) {
    if (!p.locked && currentById.get(p.logicalBlockId)?.locked === true)
      operations.push({
        type: 'set-lock',
        logicalBlockId: p.logicalBlockId,
        expectedHash: p.contentHash!,
        locked: true,
      });
  }
  return operations;
}

describe('long chapter algorithm equivalence', () => {
  it('preserves the exact patch sequence over 2000 deterministic edits', () => {
    for (let run = 0; run < 2000; run += 1) {
      const original = Array.from({ length: 1 + random(25) }, (_, i) =>
        entry('p' + i, random(3) === 0),
      );
      const retained = original
        .filter(() => random(4) !== 0)
        .map((p) =>
          snapshot(
            p.logicalBlockId,
            p.logicalBlockId,
            random(3) === 0 ? p.text + '改' : p.text,
            random(2) === 0,
          ),
        );
      const inserted = Array.from({ length: 1 + random(8) }, (_, i) =>
        snapshot(i === 0 ? 'external' : null, 'new' + i, '新' + i),
      );
      const current = shuffle([...retained, ...inserted]);
      expect(buildDraftPatchOperations(original, current)).toEqual(reference(original, current));
    }
  });
  const schema = createWorldforgeEditorSchema();
  function lockPlugin() {
    const ext = createWorldforgeEditorExtensions().find((e) => e.name === 'worldforgeLockGuard')!;
    const factory = contractInput<{
      addProseMirrorPlugins: () => NonNullable<Parameters<typeof EditorState.create>[0]['plugins']>;
    }>(ext.config).addProseMirrorPlugins;
    return factory.call(ext)[0]!;
  }
  function guard(
    original: PersistedEditorBlock[],
    next: PersistedEditorBlock[],
    allowToggle: boolean,
  ) {
    const make = (p: PersistedEditorBlock) =>
      schema.node(
        'paragraph',
        {
          logicalBlockId: p.logicalBlockId,
          clientBlockId: p.logicalBlockId,
          source: p.source,
          locked: p.locked,
          contentHash: p.contentHash,
        },
        schema.text(p.text),
      );
    const state = EditorState.create({
      doc: schema.node('chapterDocument', null, original.map(make)),
      plugins: [lockPlugin()],
    });
    const tx = state.tr
      .replaceWith(0, state.doc.content.size, next.map(make))
      .setMeta('worldforgeLockCommand', allowToggle);
    return state.applyTransaction(tx).transactions.length !== 0;
  }
  it('preserves all relative common-block ordering constraints for 5000 cases', () => {
    for (let run = 0; run < 5000; run += 1) {
      const old = Array.from({ length: 2 + random(14) }, (_, i) => entry('p' + i, random(4) === 0));
      const next = shuffle([
        ...old
          .filter(() => random(6) !== 0)
          .map((p) => ({
            ...p,
            text: random(7) === 0 ? p.text + '改' : p.text,
            locked: random(7) === 0 ? !p.locked : p.locked,
          })),
        entry('new'),
      ]);
      const allow = random(2) === 0;
      const valid = old.every((p, i) => {
        if (!p.locked) return true;
        const j = next.findIndex((n) => n.logicalBlockId === p.logicalBlockId);
        if (j === -1 || next[j]!.text !== p.text || (!allow && !next[j]!.locked)) return false;
        return old.every((q, k) => {
          const l = next.findIndex((n) => n.logicalBlockId === q.logicalBlockId);
          return l === -1 || Math.sign(i - k) === Math.sign(j - l);
        });
      });
      expect(guard(old, next, allow)).toBe(valid);
    }
  });
  it('rejects duplicate logical IDs rather than accepting an ambiguous locked block', () => {
    const old = [entry('p', true), entry('q')];
    expect(guard(old, [old[0]!, old[0]!, old[1]!], false)).toBe(false);
  });
  it('retains compacted Unicode semantics including adjacent malformed surrogate halves', () => {
    expect(calculateWritingStatistics('𐐀 𐐁\n\uD801\n\uDC00', 3)).toEqual({
      characterCount: 3,
      textCount: 3,
      paragraphCount: 3,
      progressPercent: null,
    });
  });
});
