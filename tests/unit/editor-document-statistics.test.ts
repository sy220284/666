import { expect, it } from 'vitest';
import {
  calculateDocumentWritingStatistics,
  calculateWritingStatistics,
  createWorldforgeEditorSchema,
  EditorState,
} from '../../packages/editor-core/src/index.js';

const schema = createWorldforgeEditorSchema();
it('matches compacted text across all block types and surrogate boundaries', () => {
  const document = schema.node('chapterDocument', null, [
    schema.node('paragraph', null, schema.text('雨𐐀　🙂\t\uD801 ')),
    schema.node('separator'),
    schema.node('dialogue', null, schema.text(' \uDC00 42')),
    schema.node('heading', null, schema.text('章。')),
  ]);
  const oracle = (doc: typeof document) =>
    calculateWritingStatistics(doc.textContent, doc.childCount, 42);
  expect(calculateDocumentWritingStatistics(document, 42)).toEqual(oracle(document));
  const state = EditorState.create({ doc: document });
  let changed = state.apply(state.tr.insertText('新字', 2));
  expect(calculateDocumentWritingStatistics(changed.doc, 42)).toEqual(oracle(changed.doc));
  changed = changed.apply(
    changed.tr.setNodeMarkup(0, undefined, {
      ...changed.doc.child(0).attrs,
      contentHash: 'changed',
    }),
  );
  expect(calculateDocumentWritingStatistics(changed.doc, 42)).toEqual(oracle(changed.doc));
});

it('matches ordinary Unicode text after editing a single block and changing metadata', () => {
  const document = schema.node('chapterDocument', null, [
    schema.node('paragraph', null, schema.text('雨落旧城　🙂𐐀')),
    schema.node('separator'),
    schema.node('dialogue', null, schema.text('  “Wind 42”\n')),
    schema.node('heading', null, schema.text('章。')),
  ]);
  const oracle = (doc: typeof document) =>
    calculateWritingStatistics(doc.textContent, doc.childCount, 42);
  expect(calculateDocumentWritingStatistics(document, 42)).toEqual(oracle(document));
  const edited = EditorState.create({ doc: document }).tr.insertText('新字', 2).doc;
  expect(calculateDocumentWritingStatistics(edited, 42)).toEqual(oracle(edited));
  const metadata = EditorState.create({ doc: edited }).tr.setNodeMarkup(0, undefined, {
    ...edited.child(0).attrs,
    contentHash: 'saved',
  }).doc;
  expect(metadata.child(0).content).toBe(edited.child(0).content);
  expect(calculateDocumentWritingStatistics(metadata, 42)).toEqual(oracle(metadata));
});
