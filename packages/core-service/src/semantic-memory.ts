import { offlineScorer } from './offline-memory.js';
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  MemoryRecallOutputSchema,
  MemoryRecallPreviewSchema,
  MemoryRecallResultSchema,
  MemoryRecallScopeSchema,
  MemoryRecallSelectionSchema,
  type MemoryRecallPreview,
  type MemoryRecallResult,
  type MemoryRecallScope,
  type MemoryRecallSelection,
} from '@worldforge/contracts';
import { stableJson } from './stable-json.js';
import { weightedTerms, type HistoricalEvidence } from './story-recall.js';

export const MEMORY_RECALL_PROMPT_ID = 'worldforge.memory-recall';
export const memoryHash = (value: string) => createHash('sha256').update(value).digest('hex');
function conflict(message: string): never {
  throw Object.assign(new Error(message), { code: 'COMMON_CONFLICT_003', retryable: false });
}
function chapters(db: DatabaseSync, projectId: string, chapterId: string) {
  const rows = db
    .prepare(
      `SELECT c.id, c.title, c.final_version_id AS versionId
    FROM chapters c JOIN volumes v ON v.id=c.volume_id
    WHERE v.project_id=? AND v.deleted_at IS NULL AND c.deleted_at IS NULL
    ORDER BY v.order_key,c.order_key,c.id`,
    )
    .all(projectId);
  const end = rows.findIndex((row) => row.id === chapterId);
  if (end < 0) conflict('The memory target chapter no longer belongs to this project.');
  return rows.slice(0, end);
}

/** All candidates come from the author-selected historical range, not lexical search hits.
 * Windows cover that range in order; a visible cursor, not a false completeness claim, handles
 * text outside the per-call budget. No model, embedding, network or persistent index is used here. */
export function prepareMemoryRecall(
  db: DatabaseSync,
  projectId: string,
  chapterId: string,
  raw: MemoryRecallScope,
  offline = false,
): MemoryRecallPreview {
  const scope = MemoryRecallScopeSchema.parse({
    query: raw.query,
    intentKey: raw.intentKey,
    rangeStart: raw.rangeStart,
    rangeEnd: raw.rangeEnd,
    offset: raw.offset,
    maxCharacters: raw.maxCharacters,
  });

  type Hit = { score: number; passage: MemoryRecallPreview['passages'][number] };
  const best: Hit[] = [];
  const leaders: Hit[] = [];
  const prior = chapters(db, projectId, chapterId);
  const selected = prior.slice(scope.rangeStart - 1, scope.rangeEnd);
  const rank = offline
    ? offlineScorer(
        db,
        scope.query,
        weightedTerms(
          db,
          projectId,
          chapterId,
          selected.map((c) => String(c.id)),
          scope.query,
          true,
        ),
      )
    : null;
  const passages: MemoryRecallPreview['passages'] = [];
  let totalPassages = 0;
  let sentCharacters = 0;
  let nextOffset: number | null = null;
  for (const [position, chapter] of selected.entries()) {
    if (typeof chapter.versionId !== 'string') continue;
    let leader: Hit | undefined;
    const blocks = db
      .prepare(
        `SELECT b.logical_block_id AS blockId,b.text,b.content_hash AS blockHash
      FROM version_blocks b JOIN versions v ON v.id=b.version_id
      WHERE v.id=? AND v.chapter_id=? ORDER BY b.order_key,b.logical_block_id`,
      )
      .iterate(chapter.versionId, String(chapter.id));
    for (const block of blocks) {
      const text = String(block.text);
      if (!text.trim()) continue;
      let textHash: string | undefined;
      for (let start = 0; start < text.length;) {
        let end = Math.min(start + 800, text.length);
        if (
          end < text.length &&
          /[\uD800-\uDBFF]/u.test(text.charAt(end - 1)) &&
          /[\uDC00-\uDFFF]/u.test(text.charAt(end))
        )
          end -= 1;
        const body = text.slice(start, end);
        const index = totalPassages++;
        const score = rank?.(body) ?? 0;
        if (
          rank
            ? score > 0 &&
              (!leader ||
                score > leader.score ||
                best.length < 8 ||
                score > best[best.length - 1]!.score)
            : index >= scope.offset && nextOffset === null
        ) {
          if (
            !rank &&
            (passages.length >= 40 || sentCharacters + body.length > scope.maxCharacters)
          ) {
            nextOffset = index;
          } else {
            textHash ??= memoryHash(text);
            const passage = {
              id: memoryHash(stableJson([chapter.versionId, block.blockId, start, end, textHash])),
              chapterId: String(chapter.id),
              chapterTitle: String(chapter.title),
              chapterPosition: scope.rangeStart + position,
              versionId: chapter.versionId,
              blockId: String(block.blockId),
              blockHash: String(block.blockHash),
              textHash: textHash,
              start,
              end,
              text: body,
            };
            if (rank) {
              const hit = { score, passage };
              if (!leader || score > leader.score) leader = hit;
              best.push(hit);
              best.sort((a, b) => b.score - a.score);
              if (best.length > 8) best.pop();
            } else {
              passages.push(passage);
              sentCharacters += body.length;
            }
          }
        }
        start = end;
      }
    }
    if (leader) leaders.push(leader);
  }
  // An equally relevant chapter should be represented before repeated hits in one chapter.
  // Keep the original passage offsets and online approval windows unchanged.
  const seen = new Set<string>();
  for (const { passage } of [...leaders, ...best].sort((a, b) => b.score - a.score)) {
    if (passages.length >= 8) break;
    if (seen.has(passage.id) || sentCharacters + passage.text.length > scope.maxCharacters)
      continue;
    seen.add(passage.id);
    passages.push(passage);
    sentCharacters += passage.text.length;
  }
  const value = {
    scope,
    priorChapterCount: prior.length,
    finalizedChapterCount: selected.filter((chapter) => typeof chapter.versionId === 'string')
      .length,
    totalPassages,
    nextOffset,
    sentCharacters,
    passages,
  };
  // Order, final identities and passage boundaries are part of the consent snapshot.
  const snapshotHash = memoryHash(stableJson({ projectId, chapterId, value }));
  return MemoryRecallPreviewSchema.parse({ ...value, snapshotHash });
}

/** Model text is never used as evidence unless it is an exact, unique span in a sent passage. */
export function groundMemoryRecall(
  preview: MemoryRecallPreview,
  raw: unknown,
): MemoryRecallResult['evidence'] {
  const output = MemoryRecallOutputSchema.parse(raw);
  const seen = new Set<string>();
  return output.matches.map((match) => {
    const passage = preview.passages.find((item) => item.id === match.passageId);
    if (!passage || seen.has(match.passageId))
      conflict('The memory result references an unknown or duplicate passage.');
    const start = passage.text.indexOf(match.quote);
    if (start < 0 || passage.text.indexOf(match.quote, start + 1) !== -1)
      conflict('The memory quotation is not a unique original span.');
    seen.add(match.passageId);
    return { ...passage, quote: match.quote };
  });
}

function evidenceIsCurrent(
  db: DatabaseSync,
  projectId: string,
  chapterId: string,
  result: MemoryRecallResult,
): boolean {
  const prior = new Map(
    chapters(db, projectId, chapterId).map((row) => [String(row.id), row.versionId]),
  );
  return result.evidence.every((evidence) => {
    if (prior.get(evidence.chapterId) !== evidence.versionId) return false;
    const row = db
      .prepare(
        'SELECT text,content_hash AS blockHash FROM version_blocks WHERE version_id=? AND logical_block_id=?',
      )
      .get(evidence.versionId, evidence.blockId);
    return (
      row?.blockHash === evidence.blockHash &&
      typeof row.text === 'string' &&
      memoryHash(row.text) === evidence.textHash &&
      row.text.slice(evidence.start, evidence.end) === evidence.text &&
      evidence.text.includes(evidence.quote)
    );
  });
}

export function readMemoryRecall(
  db: DatabaseSync,
  projectId: string,
  chapterId: string,
  runId: string,
): MemoryRecallResult | null {
  const row = db
    .prepare(
      `SELECT receipt_json AS receipt FROM semantic_memory_recalls r
    JOIN generation_runs run ON run.id=r.run_id AND run.project_id=r.project_id AND run.chapter_id=r.chapter_id
    WHERE r.run_id=? AND r.project_id=? AND r.chapter_id=? AND run.status='succeeded' AND run.prompt_id=?`,
    )
    .get(runId, projectId, chapterId, MEMORY_RECALL_PROMPT_ID);
  if (typeof row?.receipt !== 'string') return null;
  const result = MemoryRecallResultSchema.parse(JSON.parse(row.receipt));
  if (result.runId !== runId) conflict('The memory receipt belongs to another run.');
  const source = db
    .prepare(
      `SELECT metadata_json AS metadata FROM generation_input_sources
    WHERE run_id=? AND source_type='scope' AND source_id=?`,
    )
    .get(runId, chapterId);
  let currentScope = false;
  if (typeof source?.metadata === 'string') {
    const metadata: unknown = JSON.parse(source.metadata);
    const scope = MemoryRecallScopeSchema.safeParse(
      metadata && typeof metadata === 'object' && 'scope' in metadata ? metadata.scope : undefined,
    );
    currentScope =
      scope.success &&
      prepareMemoryRecall(db, projectId, chapterId, scope.data).snapshotHash ===
        result.snapshotHash;
  }
  return {
    ...result,
    status:
      currentScope && evidenceIsCurrent(db, projectId, chapterId, result) ? 'current' : 'stale',
  };
}

export function selectedMemoryEvidence(
  db: DatabaseSync,
  projectId: string,
  chapterId: string,
  intentKey: string | undefined,
  raw: MemoryRecallSelection,
): HistoricalEvidence[] {
  const selection = MemoryRecallSelectionSchema.parse(raw);
  const result = readMemoryRecall(db, projectId, chapterId, selection.runId);
  if (!result || result.status !== 'current' || result.intentKey !== intentKey)
    conflict('The selected historical references are stale or belong to another writing request.');
  if (new Set(selection.evidenceIds).size !== selection.evidenceIds.length)
    conflict('Duplicate memory selection.');
  return selection.evidenceIds.map((id) => {
    const evidence = result.evidence.find((item) => item.id === id);
    if (!evidence) conflict('The selected memory passage does not belong to this result.');
    return {
      evidenceId: evidence.id,
      recallRunId: result.runId,
      chapterId: evidence.chapterId,
      chapterTitle: evidence.chapterTitle,
      versionId: evidence.versionId,
      blockId: evidence.blockId,
      excerpt: evidence.quote,
      relevance: 0.995,
    };
  });
}
