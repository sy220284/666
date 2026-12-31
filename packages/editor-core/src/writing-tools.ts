import type { Fragment, Node as ProseMirrorNode } from '@tiptap/pm/model';

export interface WritingStatistics {
  readonly characterCount: number;
  readonly textCount: number;
  readonly paragraphCount: number;
  readonly progressPercent: number | null;
}

export interface TextRange {
  readonly from: number;
  readonly to: number;
}

export function calculateWritingStatistics(
  text: string,
  paragraphCount: number,
  targetWordMax?: number | null,
): WritingStatistics {
  const compact = text.replace(/\s/gu, '');
  const characterCount = Array.from(compact).length;
  const textCount = Array.from(compact.matchAll(/[\p{L}\p{N}]/gu)).length;
  const maximum = targetWordMax && targetWordMax > 0 ? targetWordMax : null;
  return {
    characterCount,
    textCount,
    paragraphCount: Math.max(0, Math.trunc(paragraphCount)),
    progressPercent:
      maximum === null ? null : Math.min(100, Math.round((textCount / maximum) * 100)),
  };
}

interface FragmentStatistics {
  readonly characterCount: number;
  readonly textCount: number;
  readonly first: number;
  readonly last: number;
}

const fragmentStatistics = new WeakMap<Fragment, FragmentStatistics>();
const letterOrNumber = /[\p{L}\p{N}]/u;

function countFragment(node: ProseMirrorNode): FragmentStatistics {
  const cached = fragmentStatistics.get(node.content);
  if (cached) return cached;
  const compact = node.textContent.replace(/\s/gu, '');
  let characterCount = 0;
  let textCount = 0;
  for (const character of compact) {
    characterCount += 1;
    if (letterOrNumber.test(character)) textCount += 1;
  }
  const result = {
    characterCount,
    textCount,
    first: compact.charCodeAt(0),
    last: compact.charCodeAt(compact.length - 1),
  };
  fragmentStatistics.set(node.content, result);
  return result;
}

/** ProseMirror shares immutable fragments across edits and metadata-only changes. */
export function calculateDocumentWritingStatistics(
  document: ProseMirrorNode,
  targetWordMax?: number | null,
): WritingStatistics {
  let characterCount = 0;
  let textCount = 0;
  let last = Number.NaN;
  for (let index = 0; index < document.childCount; index += 1) {
    const counts = countFragment(document.child(index));
    if (counts.characterCount === 0) continue;
    // Removing whitespace can join isolated UTF-16 surrogate halves from
    // different blocks. Preserve the whole-string oracle in that rare case.
    if (last >= 0xd800 && last <= 0xdbff && counts.first >= 0xdc00 && counts.first <= 0xdfff) {
      return calculateWritingStatistics(document.textContent, document.childCount, targetWordMax);
    }
    characterCount += counts.characterCount;
    textCount += counts.textCount;
    last = counts.last;
  }
  const maximum = targetWordMax && targetWordMax > 0 ? targetWordMax : null;
  return {
    characterCount,
    textCount,
    paragraphCount: document.childCount,
    progressPercent:
      maximum === null ? null : Math.min(100, Math.round((textCount / maximum) * 100)),
  };
}

export function findTextRanges(
  text: string,
  query: string,
  caseSensitive = false,
): readonly TextRange[] {
  if (!query) return [];
  const source = caseSensitive ? text : text.toLocaleLowerCase();
  const needle = caseSensitive ? query : query.toLocaleLowerCase();
  if (!needle) return [];
  const ranges: TextRange[] = [];
  let offset = 0;
  while (offset <= source.length - needle.length) {
    const found = source.indexOf(needle, offset);
    if (found < 0) break;
    ranges.push({ from: found, to: found + query.length });
    offset = found + Math.max(1, query.length);
  }
  return ranges;
}

export function replaceTextRanges(
  text: string,
  query: string,
  replacement: string,
  replaceAll: boolean,
  caseSensitive = false,
): string {
  const ranges = findTextRanges(text, query, caseSensitive);
  const selected = replaceAll ? ranges : ranges.slice(0, 1);
  let result = text;
  for (const range of [...selected].reverse()) {
    result = result.slice(0, range.from) + replacement + result.slice(range.to);
  }
  return result;
}
