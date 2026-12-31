import { Editor, Extension, Node, getSchema, type JSONContent } from '@tiptap/core';
import { baseKeymap, joinBackward, splitBlockAs } from '@tiptap/pm/commands';
import { history, redo, undo } from '@tiptap/pm/history';
import { keymap } from '@tiptap/pm/keymap';
import type { Node as ProseMirrorNode, Schema } from '@tiptap/pm/model';
import { Plugin, type Command, type EditorState } from '@tiptap/pm/state';

export { EditorState, NodeSelection, TextSelection } from '@tiptap/pm/state';
export { Editor };

export type WorldforgeBlockType = 'paragraph' | 'dialogue' | 'heading' | 'separator';
export type WorldforgeBlockSource = 'manual' | 'ai' | 'mixed' | 'imported';

export interface WorldforgeBlockAttributes {
  readonly headingLevel?: number | undefined;
}

export interface PersistedEditorBlock {
  readonly logicalBlockId: string;
  readonly clientBlockId?: string | null | undefined;
  readonly blockType: WorldforgeBlockType;
  readonly text: string;
  readonly attributes: WorldforgeBlockAttributes;
  readonly source: WorldforgeBlockSource;
  readonly locked: boolean;
  readonly contentHash: string | null;
}

export interface DraftSnapshotEditorBlock {
  readonly clientBlockId: string;
  readonly logicalBlockId: string | null;
  readonly blockType: WorldforgeBlockType;
  readonly text: string;
  readonly attributes: WorldforgeBlockAttributes;
  readonly locked?: boolean | undefined;
}

const supportedBlockTypes = new Set<WorldforgeBlockType>([
  'paragraph',
  'dialogue',
  'heading',
  'separator',
]);
const supportedSources = new Set<WorldforgeBlockSource>(['manual', 'ai', 'mixed', 'imported']);
const LOCK_COMMAND_META = 'worldforgeLockCommand';

function blockAttributes() {
  return {
    logicalBlockId: {
      default: null,
      keepOnSplit: false,
      parseHTML: (element: { getAttribute(name: string): string | null }) =>
        element.getAttribute('data-logical-block-id'),
      renderHTML: (attributes: Record<string, unknown>) =>
        typeof attributes.logicalBlockId === 'string'
          ? { 'data-logical-block-id': attributes.logicalBlockId }
          : {},
    },
    clientBlockId: {
      default: null,
      keepOnSplit: false,
      parseHTML: (element: { getAttribute(name: string): string | null }) =>
        element.getAttribute('data-client-block-id'),
      renderHTML: (attributes: Record<string, unknown>) =>
        typeof attributes.clientBlockId === 'string'
          ? { 'data-client-block-id': attributes.clientBlockId }
          : {},
    },
    source: {
      default: 'manual',
      parseHTML: (element: { getAttribute(name: string): string | null }) =>
        element.getAttribute('data-source') ?? 'manual',
      renderHTML: (attributes: Record<string, unknown>) => ({
        'data-source': typeof attributes.source === 'string' ? attributes.source : 'manual',
      }),
    },
    locked: {
      default: false,
      parseHTML: (element: { getAttribute(name: string): string | null }) =>
        element.getAttribute('data-locked') === 'true',
      renderHTML: (attributes: Record<string, unknown>) => ({
        'data-locked': attributes.locked === true ? 'true' : 'false',
        ...(attributes.locked === true ? { 'aria-label': '已锁定正文块' } : {}),
      }),
    },
    contentHash: {
      default: null,
      parseHTML: (element: { getAttribute(name: string): string | null }) =>
        element.getAttribute('data-content-hash'),
      renderHTML: (attributes: Record<string, unknown>) =>
        typeof attributes.contentHash === 'string'
          ? { 'data-content-hash': attributes.contentHash }
          : {},
    },
  };
}

const ChapterDocument = Node.create({
  name: 'chapterDocument',
  topNode: true,
  content: '(paragraph | dialogue | heading | separator)+',
});
const TextNode = Node.create({ name: 'text', group: 'inline' });
const ParagraphBlock = Node.create({
  name: 'paragraph',
  group: 'block',
  content: 'text*',
  addAttributes: blockAttributes,
  parseHTML: () => [{ tag: 'p' }, { tag: 'div' }],
  renderHTML: ({ HTMLAttributes }) => [
    'p',
    { ...HTMLAttributes, 'data-block-type': 'paragraph' },
    0,
  ],
});
const DialogueBlock = Node.create({
  name: 'dialogue',
  group: 'block',
  content: 'text*',
  addAttributes: blockAttributes,
  parseHTML: () => [{ tag: 'p[data-block-type="dialogue"]' }, { tag: 'blockquote' }],
  renderHTML: ({ HTMLAttributes }) => [
    'p',
    { ...HTMLAttributes, 'data-block-type': 'dialogue' },
    0,
  ],
});
const HeadingBlock = Node.create({
  name: 'heading',
  group: 'block',
  content: 'text*',
  addAttributes() {
    return {
      ...blockAttributes(),
      headingLevel: {
        default: 2,
        parseHTML: (element: { tagName?: string }) => {
          const parsed = Number(element.tagName?.slice(1) ?? 2);
          return Number.isInteger(parsed) && parsed >= 1 && parsed <= 6 ? parsed : 2;
        },
        renderHTML: () => ({}),
      },
    };
  },
  parseHTML: () => [1, 2, 3, 4, 5, 6].map((level) => ({ tag: `h${level}` })),
  renderHTML: ({ node, HTMLAttributes }) => {
    const level = Number(node.attrs.headingLevel);
    const tag = Number.isInteger(level) && level >= 1 && level <= 6 ? `h${level}` : 'h2';
    return [tag, { ...HTMLAttributes, 'data-block-type': 'heading' }, 0];
  },
});
const SeparatorBlock = Node.create({
  name: 'separator',
  group: 'block',
  atom: true,
  selectable: true,
  addAttributes: blockAttributes,
  parseHTML: () => [{ tag: 'hr' }],
  renderHTML: ({ HTMLAttributes }) => ['hr', { ...HTMLAttributes, 'data-block-type': 'separator' }],
});

let temporaryIdSequence = 0;
function temporaryClientBlockId(): string {
  temporaryIdSequence += 1;
  return `temporary-${Date.now().toString(36)}-${temporaryIdSequence.toString(36)}`;
}

function optionalString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function logicalBlockId(node: ProseMirrorNode): string | null {
  return optionalString(node.attrs.logicalBlockId);
}

function lockedBlocksPreserved(
  previous: ProseMirrorNode,
  next: ProseMirrorNode,
  allowLockToggle: boolean,
): boolean {
  const nextById = new Map<string, { node: ProseMirrorNode; index: number }>();
  for (let index = 0; index < next.childCount; index += 1) {
    const node = next.child(index);
    const id = logicalBlockId(node);
    if (!id) continue;
    if (nextById.has(id)) return false;
    nextById.set(id, { node, index });
  }

  // A locked block may not cross ANY retained persisted block. The maximum
  // next-position in its original prefix and minimum in its original suffix
  // prove the two strict ordering constraints in linear time.
  let prefixMax = -1;
  const previousIds = new Set<string>();
  for (let index = 0; index < previous.childCount; index += 1) {
    const node = previous.child(index);
    const id = logicalBlockId(node);
    if (id && previousIds.has(id)) return false;
    if (id) previousIds.add(id);
    const candidate = id ? nextById.get(id) : undefined;
    if (node.attrs.locked === true) {
      if (!candidate || candidate.index <= prefixMax) return false;
      const nextNode = candidate.node;
      const sameSemanticContent =
        node.type.name === nextNode.type.name &&
        node.textContent === nextNode.textContent &&
        node.attrs.source === nextNode.attrs.source &&
        (node.type.name !== 'heading' || node.attrs.headingLevel === nextNode.attrs.headingLevel);
      if (!sameSemanticContent || (!allowLockToggle && nextNode.attrs.locked !== true))
        return false;
    }
    if (candidate) prefixMax = Math.max(prefixMax, candidate.index);
  }

  let suffixMin = next.childCount;
  for (let index = previous.childCount - 1; index >= 0; index -= 1) {
    const node = previous.child(index);
    const id = logicalBlockId(node);
    const candidate = id ? nextById.get(id) : undefined;
    if (!candidate) continue;
    if (node.attrs.locked === true && candidate.index >= suffixMin) return false;
    suffixMin = Math.min(suffixMin, candidate.index);
  }
  return true;
}

function createWorldforgeLockGuardPlugin(): Plugin {
  return new Plugin({
    filterTransaction(transaction, state) {
      if (!transaction.docChanged) return true;
      return lockedBlocksPreserved(
        state.doc,
        transaction.doc,
        transaction.getMeta(LOCK_COMMAND_META) === true,
      );
    },
  });
}

function nextUniqueClientBlockId(
  clientBlockIdFactory: () => string,
  usedClientBlockIds: ReadonlySet<string>,
): string {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const candidate = clientBlockIdFactory();
    if (candidate.length > 0 && !usedClientBlockIds.has(candidate)) return candidate;
  }
  throw new RangeError('Unable to assign a unique editor clientBlockId.');
}

/**
 * Persists a stable client identity on every top-level block introduced by paste or structural
 * editing. The metadata-only appended transaction is excluded from undo history and never changes
 * semantic content. Duplicate client identities are repaired conservatively before autosave.
 */
export function createWorldforgeClientIdentityPlugin(
  clientBlockIdFactory: () => string = temporaryClientBlockId,
): Plugin {
  return new Plugin({
    appendTransaction(_transactions, _oldState, newState) {
      let transaction = newState.tr;
      let changed = false;
      const usedClientBlockIds = new Set<string>();
      newState.doc.forEach((node, offset) => {
        const clientBlockId = optionalString(node.attrs.clientBlockId);
        if (clientBlockId && !usedClientBlockIds.has(clientBlockId)) {
          usedClientBlockIds.add(clientBlockId);
          return;
        }
        const assigned = nextUniqueClientBlockId(clientBlockIdFactory, usedClientBlockIds);
        usedClientBlockIds.add(assigned);
        transaction = transaction.setNodeMarkup(offset, undefined, {
          ...node.attrs,
          clientBlockId: assigned,
        });
        changed = true;
      });
      if (!changed) return null;
      transaction.setMeta('addToHistory', false);
      transaction.setMeta(LOCK_COMMAND_META, true);
      return transaction;
    },
  });
}

function selectedWorldforgeBlock(
  state: EditorState,
): { readonly node: ProseMirrorNode; readonly position: number } | null {
  const { $from } = state.selection;
  const targetNode = $from.depth >= 1 ? $from.node(1) : state.doc.nodeAt(state.selection.from);
  if (
    !targetNode ||
    !supportedBlockTypes.has(targetNode.type.name as WorldforgeBlockType) ||
    !logicalBlockId(targetNode)
  ) {
    return null;
  }
  return { node: targetNode, position: $from.depth >= 1 ? $from.before(1) : state.selection.from };
}

export const toggleWorldforgeBlockLock: Command = (state, dispatch) => {
  const target = selectedWorldforgeBlock(state);
  if (!target) return false;
  if (dispatch) {
    const transaction = state.tr.setNodeMarkup(target.position, undefined, {
      ...target.node.attrs,
      locked: target.node.attrs.locked !== true,
    });
    transaction.setMeta(LOCK_COMMAND_META, true);
    dispatch(transaction);
  }
  return true;
};

export function selectedWorldforgeBlockLocked(editor: Editor): boolean | null {
  const target = selectedWorldforgeBlock(editor.state);
  return target ? target.node.attrs.locked === true : null;
}

export function toggleWorldforgeEditorBlockLock(editor: Editor): boolean {
  return toggleWorldforgeBlockLock(editor.state, editor.view.dispatch, editor.view);
}

export function splitWorldforgeBlock(
  clientBlockIdFactory: () => string = temporaryClientBlockId,
): Command {
  return splitBlockAs((node) => {
    if (!supportedBlockTypes.has(node.type.name as WorldforgeBlockType) || !node.isTextblock) {
      return null;
    }
    const source = node.attrs.source === 'ai' ? 'mixed' : node.attrs.source;
    return {
      type: node.type,
      attrs: {
        ...node.attrs,
        logicalBlockId: null,
        clientBlockId: clientBlockIdFactory(),
        source,
        locked: false,
        contentHash: null,
      },
    };
  });
}

export const joinWorldforgeBlockBackward: Command = (state, dispatch, view) => {
  if (!state.selection.empty || state.selection.$from.parentOffset !== 0) return false;
  return joinBackward(state, dispatch, view);
};

export function isDestructiveKeyDeferred(
  key: string,
  viewIsComposing: boolean,
  eventIsComposing: boolean,
): boolean {
  return (
    (viewIsComposing || eventIsComposing) &&
    (key === 'Enter' || key === 'Backspace' || key === 'Delete')
  );
}

function compositionSafe(command: Command): Command {
  return (state, dispatch, view) => (view?.composing ? false : command(state, dispatch, view));
}

export const undoWorldforgeCommand: Command = undo;
export const redoWorldforgeCommand: Command = redo;
export function createWorldforgeHistoryPlugin() {
  return history();
}

export function createWorldforgeEditorExtensions(
  clientBlockIdFactory: () => string = temporaryClientBlockId,
) {
  const LockGuard = Extension.create({
    name: 'worldforgeLockGuard',
    addProseMirrorPlugins() {
      return [createWorldforgeLockGuardPlugin()];
    },
  });
  const ClientIdentity = Extension.create({
    name: 'worldforgeClientIdentity',
    addProseMirrorPlugins() {
      return [createWorldforgeClientIdentityPlugin(clientBlockIdFactory)];
    },
  });
  const EditingHistory = Extension.create({
    name: 'worldforgeEditingHistory',
    addProseMirrorPlugins() {
      const commands = { ...baseKeymap };
      const defaultEnter = commands.Enter;
      const splitBlock = splitWorldforgeBlock(clientBlockIdFactory);
      commands.Enter = compositionSafe((state, dispatch, view) => {
        if (splitBlock(state, dispatch, view)) return true;
        return defaultEnter?.(state, dispatch, view) ?? false;
      });
      commands.Backspace = compositionSafe(commands.Backspace ?? joinWorldforgeBlockBackward);
      if (commands.Delete) commands.Delete = compositionSafe(commands.Delete);
      commands['Mod-z'] = undoWorldforgeCommand;
      commands['Shift-Mod-z'] = redoWorldforgeCommand;
      commands['Mod-y'] = redoWorldforgeCommand;
      commands['Mod-Shift-l'] = compositionSafe(toggleWorldforgeBlockLock);
      return [createWorldforgeHistoryPlugin(), keymap(commands)];
    },
  });
  return [
    ChapterDocument,
    TextNode,
    ParagraphBlock,
    DialogueBlock,
    HeadingBlock,
    SeparatorBlock,
    LockGuard,
    ClientIdentity,
    EditingHistory,
  ];
}

export function createWorldforgeEditorSchema(): Schema {
  return getSchema(createWorldforgeEditorExtensions());
}

function textContent(node: JSONContent): string {
  if (node.type === 'text') return node.text ?? '';
  return (node.content ?? []).map(textContent).join('');
}

function jsonBlock(
  blockType: WorldforgeBlockType,
  text: string,
  attrs: Record<string, unknown>,
): JSONContent {
  return {
    type: blockType,
    attrs,
    ...(blockType !== 'separator' && text.length > 0 ? { content: [{ type: 'text', text }] } : {}),
  };
}

export function documentToTiptapJson(blocks: readonly PersistedEditorBlock[]): JSONContent {
  const source =
    blocks.length > 0
      ? blocks
      : [
          {
            logicalBlockId: temporaryClientBlockId(),
            blockType: 'paragraph' as const,
            text: '',
            attributes: {},
            source: 'manual' as const,
            locked: false,
            contentHash: null,
          },
        ];
  return {
    type: 'chapterDocument',
    content: source.map((block) =>
      jsonBlock(block.blockType, block.text, {
        logicalBlockId: block.logicalBlockId,
        clientBlockId: block.logicalBlockId,
        source: block.source,
        locked: block.locked,
        contentHash: block.contentHash,
        ...(block.blockType === 'heading'
          ? { headingLevel: block.attributes.headingLevel ?? 2 }
          : {}),
      }),
    ),
  };
}

function snapshotBlock(
  type: string | undefined,
  attrs: Record<string, unknown>,
  getText: () => string,
  clientBlockIdFactory: () => string,
): DraftSnapshotEditorBlock {
  if (!supportedBlockTypes.has(type as WorldforgeBlockType)) {
    throw new RangeError(`Unsupported editor block: ${type ?? 'unknown'}`);
  }
  const blockType = type as WorldforgeBlockType;
  const logicalId = optionalString(attrs.logicalBlockId);
  const clientBlockId = optionalString(attrs.clientBlockId) ?? logicalId ?? clientBlockIdFactory();
  const headingLevel = Number(attrs.headingLevel);
  return {
    clientBlockId,
    logicalBlockId: logicalId,
    blockType,
    text: blockType === 'separator' ? '' : getText(),
    attributes:
      blockType === 'heading' &&
      Number.isInteger(headingLevel) &&
      headingLevel >= 1 &&
      headingLevel <= 6
        ? { headingLevel }
        : {},
    locked: attrs.locked === true,
  };
}

export function tiptapJsonToDraftSnapshot(
  document: JSONContent,
  clientBlockIdFactory: () => string = temporaryClientBlockId,
): DraftSnapshotEditorBlock[] {
  if (document.type !== 'chapterDocument' || !document.content || document.content.length === 0) {
    throw new RangeError('The editor document must contain at least one supported block.');
  }
  return document.content.map((node) =>
    snapshotBlock(node.type, node.attrs ?? {}, () => textContent(node), clientBlockIdFactory),
  );
}

const blockSnapshots = new WeakMap<ProseMirrorNode, DraftSnapshotEditorBlock>();

/** Build a request-owned snapshot without reserializing immutable, unchanged nodes. */
export function draftDocumentToSnapshot(
  document: ProseMirrorNode,
  clientBlockIdFactory: () => string = temporaryClientBlockId,
): DraftSnapshotEditorBlock[] {
  if (document.type.name !== 'chapterDocument' || document.childCount === 0) {
    throw new RangeError('The editor document must contain at least one supported block.');
  }
  const blocks: DraftSnapshotEditorBlock[] = [];
  document.forEach((node) => {
    const cached = blockSnapshots.get(node);
    if (cached) {
      blocks.push(cached);
      return;
    }
    assertBlockMetadata(node.type.name, node.attrs);
    const block = snapshotBlock(
      node.type.name,
      node.attrs,
      () => node.textContent,
      clientBlockIdFactory,
    );
    const immutable = Object.freeze({ ...block, attributes: Object.freeze(block.attributes) });
    // Missing ids need the caller's factory, so they cannot be memoized.
    if (optionalString(node.attrs.clientBlockId) || optionalString(node.attrs.logicalBlockId)) {
      blockSnapshots.set(node, immutable);
    }
    blocks.push(immutable);
  });
  return blocks;
}

export function plainTextToTiptapContent(
  text: string,
  clientBlockIdFactory: () => string = temporaryClientBlockId,
): JSONContent[] {
  const lines = text.replaceAll('\r\n', '\n').replaceAll('\r', '\n').split('\n');
  return (lines.length > 0 ? lines : ['']).map((line) =>
    jsonBlock('paragraph', line, {
      logicalBlockId: null,
      clientBlockId: clientBlockIdFactory(),
      source: 'manual',
      locked: false,
      contentHash: null,
    }),
  );
}

export function undoWorldforgeEditor(editor: Editor): boolean {
  return undoWorldforgeCommand(editor.state, editor.view.dispatch);
}
export function redoWorldforgeEditor(editor: Editor): boolean {
  return redoWorldforgeCommand(editor.state, editor.view.dispatch);
}

function assertBlockMetadata(type: string | undefined, attrs: Record<string, unknown>): void {
  if (!supportedBlockTypes.has(type as WorldforgeBlockType)) {
    throw new RangeError(`Unsupported editor block: ${type ?? 'unknown'}`);
  }
  const source = attrs.source;
  if (source !== undefined && !supportedSources.has(source as WorldforgeBlockSource)) {
    throw new RangeError(`Unsupported editor source: ${String(source)}`);
  }
  const locked = attrs.locked;
  if (locked !== undefined && typeof locked !== 'boolean') {
    throw new RangeError('Editor locked metadata must be boolean.');
  }
}

export function assertEditorNodeMetadata(document: JSONContent): void {
  for (const node of document.content ?? []) {
    assertBlockMetadata(node.type, node.attrs ?? {});
  }
}
