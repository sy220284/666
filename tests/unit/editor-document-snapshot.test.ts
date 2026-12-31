import { expect, it } from 'vitest';
import {
  createWorldforgeEditorSchema,
  EditorState,
  tiptapJsonToDraftSnapshot,
  draftDocumentToSnapshot,
} from '../../packages/editor-core/src/index.js';

const schema = createWorldforgeEditorSchema();
it('reuses only unchanged PM block snapshots and preserves exact snapshot semantics', () => {
  const doc = schema.node('chapterDocument', null, [
    schema.node(
      'paragraph',
      { logicalBlockId: 'p', clientBlockId: 'p', source: 'manual' },
      schema.text('正文'),
    ),
    schema.node(
      'heading',
      { logicalBlockId: 'h', clientBlockId: 'h', source: 'ai', headingLevel: 4, locked: true },
      schema.text('标题'),
    ),
    schema.node('separator', { logicalBlockId: null, clientBlockId: 's', source: 'imported' }),
  ]);
  const original = draftDocumentToSnapshot(doc);
  expect(original).toEqual(tiptapJsonToDraftSnapshot(doc.toJSON()));
  expect(Object.isFrozen(original[0])).toBe(true);
  const changed = EditorState.create({ doc }).tr.insertText('新', 1).doc;
  const next = draftDocumentToSnapshot(changed);
  expect(next).toEqual(tiptapJsonToDraftSnapshot(changed.toJSON()));
  expect(next[0]).not.toBe(original[0]);
  expect(next[1]).toBe(original[1]);
  expect(next[2]).toBe(original[2]);
  expect(draftDocumentToSnapshot(doc)[0]).toBe(original[0]);
  const missing = schema.node('chapterDocument', null, [schema.node('paragraph')]);
  expect(draftDocumentToSnapshot(missing, () => 'fallback-1')[0]?.clientBlockId).toBe('fallback-1');
  expect(draftDocumentToSnapshot(missing, () => 'fallback-2')[0]?.clientBlockId).toBe('fallback-2');
});

it('rejects invalid persisted source and lock metadata before creating the request snapshot', () => {
  const invalid = schema.node('chapterDocument', null, [
    schema.node('paragraph', { source: 'network' }),
  ]);
  expect(() => draftDocumentToSnapshot(invalid)).toThrow('Unsupported editor source');
  const invalidLock = schema.node('chapterDocument', null, [
    schema.node('paragraph', { locked: 'true' }),
  ]);
  expect(() => draftDocumentToSnapshot(invalidLock)).toThrow('locked metadata must be boolean');
});
