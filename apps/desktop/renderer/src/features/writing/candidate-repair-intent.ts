import type {
  CandidateBlock,
  CandidateSemanticReview,
  GenerationIntent,
  ProseCandidateDocument,
} from '@worldforge/contracts';
import { sha256Text } from './selection-text-hash.js';
type ReviewIssue = CandidateSemanticReview['issues'][number];
type Range = { readonly start: number; readonly end: number };

function isSplitSurrogate(text: string, offset: number): boolean {
  if (offset <= 0 || offset >= text.length) return false;
  const previous = text.charCodeAt(offset - 1);
  const next = text.charCodeAt(offset);
  return previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff;
}

export function validRepairRange(text: string, range: Range | null): range is Range {
  return Boolean(
    range &&
    Number.isInteger(range.start) &&
    Number.isInteger(range.end) &&
    range.start >= 0 &&
    range.end > range.start &&
    range.end <= text.length &&
    !isSplitSurrogate(text, range.start) &&
    !isSplitSurrogate(text, range.end) &&
    text.slice(range.start, range.end).trim(),
  );
}

export function reviewIssueRange(block: CandidateBlock, issue: ReviewIssue): Range | null {
  const range = issue.rangeHint;
  return issue.candidateBlockId === block.candidateBlockId &&
    issue.quote &&
    validRepairRange(block.text, range) &&
    block.text.slice(range.start, range.end) === issue.quote
    ? range
    : null;
}

export async function candidateRepairIntent(
  candidate: ProseCandidateDocument,
  block: CandidateBlock,
  range: Range,
  instruction: string,
): Promise<GenerationIntent> {
  if (
    !validRepairRange(block.text, range) ||
    !instruction.trim() ||
    !candidate.blocks.some(
      (item) =>
        item.candidateBlockId === block.candidateBlockId && item.contentHash === block.contentHash,
    )
  ) {
    throw new Error('Invalid candidate repair selection.');
  }
  const selectedText = block.text.slice(range.start, range.end);
  const selectedTextHash = await sha256Text(selectedText);
  return {
    runType: 'rewrite',
    scope: {
      scopeType: 'candidate_selection',
      anchor: {
        candidateId: candidate.candidateId,
        expectedCandidateHash: candidate.contentHash,
        candidateBlockId: block.candidateBlockId,
        expectedBlockHash: block.contentHash,
        selectionStart: range.start,
        selectionEnd: range.end,
        selectedTextHash,
      },
    },
    instruction: instruction.trim(),
    targetLanguage: 'zh-CN',
  };
}
