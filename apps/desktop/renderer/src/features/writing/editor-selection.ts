import type { Chapter, DraftDocument, RewriteSelectionAnchor } from '@worldforge/contracts';
import type { Editor } from '@worldforge/editor-core';

import { sha256Text } from './selection-text-hash.js';

interface PersistedEditorSelection {
  readonly selectedText?: string;
  readonly from: number;
  readonly to: number;
  readonly anchorPath?: readonly number[];
  readonly anchorOffset?: number;
  readonly focusPath?: readonly number[];
  readonly focusOffset?: number;
}

const persistedSelectionByChapter = new Map<string, PersistedEditorSelection>();

export async function captureRewriteSelectionAnchor(
  instance: Editor,
  projectId: string,
  chapter: Chapter,
  draft: DraftDocument,
): Promise<RewriteSelectionAnchor | null> {
  const selection = instance.state.selection;
  if (selection.empty) return null;
  return selectedRange(projectId, chapter, draft, selection.from, selection.to, instance);
}

export async function capturePersistedRewriteSelectionAnchor(
  projectId: string,
  chapter: Chapter,
  draft: DraftDocument,
): Promise<RewriteSelectionAnchor | null> {
  const remembered = getPersistedEditorSelection(projectId, chapter.id);
  if (!remembered) return null;
  return selectedRange(
    projectId,
    chapter,
    draft,
    remembered.from,
    remembered.to,
    undefined,
    remembered.selectedText,
  );
}

async function selectedRange(
  projectId: string,
  chapter: Chapter,
  draft: DraftDocument,
  a: number,
  b: number,
  editor?: Editor,
  expectedText?: string,
): Promise<RewriteSelectionAnchor | null> {
  const from = Math.min(a, b);
  const to = Math.max(a, b);
  if (from === to || from < 1) return null;
  const parts = [];
  const fragments: string[] = [];
  let offset = 0;
  const document = editor?.state.doc;
  for (const [index, block] of draft.blocks.entries()) {
    if (block.blockType === 'separator') {
      if (from <= offset && to > offset) return null;
      offset += 1;
      continue;
    }
    const start = offset + 1;
    const end = start + block.text.length;
    offset = end + 1;
    if (to <= start) break;
    if (from >= end) continue;
    if (block.locked || !block.contentHash || parts.length >= 500) return null;
    if (document) {
      const node = document.maybeChild(index);
      if (
        !node ||
        node.attrs.logicalBlockId !== block.logicalBlockId ||
        node.textContent !== block.text ||
        node.attrs.locked
      )
        return null;
    }
    const selectionStart = Math.max(0, from - start);
    const selectionEnd = Math.min(to, end) - start;
    const text = block.text.slice(selectionStart, selectionEnd);
    if (!text) return null;
    fragments.push(text);
    parts.push({
      logicalBlockId: block.logicalBlockId,
      expectedBlockHash: block.contentHash,
      selectionStart,
      selectionEnd,
      selectedTextHash: sha256Text(text),
    });
  }
  if (expectedText !== undefined && fragments.join('\n\n') !== expectedText) return null;
  if (!parts.length || to > offset) return null;
  const [first, ...following] = await Promise.all(
    parts.map(async (part) => ({ ...part, selectedTextHash: await part.selectedTextHash })),
  );
  if (!first) return null;
  return {
    projectId,
    chapterId: chapter.id,
    draftId: draft.draftId,
    baseRevision: draft.revision,
    ...first,
    ...(following.length ? { following } : {}),
  };
}

function selectionKey(projectId: string, chapterId: string): string {
  return `${projectId}:${chapterId}`;
}

function pathFromEditorRoot(root: Node, node: Node): readonly number[] | null {
  const path: number[] = [];
  let current: Node | null = node;
  while (current && current !== root) {
    const parent: ParentNode | null = current.parentNode;
    if (!parent) return null;
    const index = Array.prototype.indexOf.call(parent.childNodes, current) as number;
    if (index < 0) return null;
    path.unshift(index);
    current = parent;
  }
  return current === root ? path : null;
}

function nodeFromEditorPath(root: Node, path: readonly number[]): Node | null {
  let current: Node = root;
  for (const index of path) {
    const next = current.childNodes.item(index);
    if (!next) return null;
    current = next;
  }
  return current;
}

function clampEditorSelectionOffset(node: Node, offset: number): number {
  const maximum = node.nodeType === 3 ? (node.textContent?.length ?? 0) : node.childNodes.length;
  return Math.min(Math.max(0, offset), maximum);
}

export function clampEditorTextSelection(
  from: number,
  to: number,
  contentSize: number,
): { readonly from: number; readonly to: number } {
  const maximum = Math.max(1, contentSize);
  return {
    from: Math.min(Math.max(1, from), maximum),
    to: Math.min(Math.max(1, to), maximum),
  };
}

function captureEditorSelection(instance: Editor): PersistedEditorSelection {
  const { from, to } = instance.state.selection;
  const persisted: PersistedEditorSelection = {
    ...(from !== to ? { selectedText: instance.state.doc.textBetween(from, to, '\n\n') } : {}),
    from: instance.state.selection.from,
    to: instance.state.selection.to,
  };
  const root = instance.view.dom;
  const selection = root.ownerDocument.getSelection();
  if (!selection?.anchorNode || !selection.focusNode) return persisted;
  if (!root.contains(selection.anchorNode) || !root.contains(selection.focusNode)) return persisted;
  const anchorPath = pathFromEditorRoot(root, selection.anchorNode);
  const focusPath = pathFromEditorRoot(root, selection.focusNode);
  if (!anchorPath || !focusPath) return persisted;
  return {
    ...persisted,
    anchorPath,
    anchorOffset: selection.anchorOffset,
    focusPath,
    focusOffset: selection.focusOffset,
  };
}

export function persistEditorSelection(
  projectId: string,
  chapterId: string,
  instance: Editor,
): void {
  const key = selectionKey(projectId, chapterId);
  const captured = captureEditorSelection(instance);
  const existing = persistedSelectionByChapter.get(key);
  if (
    !captured.anchorPath &&
    existing?.anchorPath &&
    existing.selectedText === captured.selectedText &&
    existing.from === captured.from &&
    existing.to === captured.to
  ) {
    return;
  }
  persistedSelectionByChapter.set(key, captured);
}

export function persistEditorSelectionRange(
  projectId: string,
  chapterId: string,
  from: number,
  to: number,
): void {
  persistedSelectionByChapter.set(selectionKey(projectId, chapterId), { from, to });
}

export function getPersistedEditorSelection(
  projectId: string,
  chapterId: string,
): PersistedEditorSelection | undefined {
  return persistedSelectionByChapter.get(selectionKey(projectId, chapterId));
}

export function restoreEditorSelection(
  instance: Editor,
  remembered: PersistedEditorSelection,
): void {
  instance.commands.setTextSelection(
    clampEditorTextSelection(remembered.from, remembered.to, instance.state.doc.content.size),
  );
  instance.view.focus();
  if (
    !remembered.anchorPath ||
    remembered.anchorOffset === undefined ||
    !remembered.focusPath ||
    remembered.focusOffset === undefined
  ) {
    return;
  }
  const root = instance.view.dom;
  const anchorNode = nodeFromEditorPath(root, remembered.anchorPath);
  const focusNode = nodeFromEditorPath(root, remembered.focusPath);
  if (!anchorNode || !focusNode) return;
  root.ownerDocument
    .getSelection()
    ?.setBaseAndExtent(
      anchorNode,
      clampEditorSelectionOffset(anchorNode, remembered.anchorOffset),
      focusNode,
      clampEditorSelectionOffset(focusNode, remembered.focusOffset),
    );
}
