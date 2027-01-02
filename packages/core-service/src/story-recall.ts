import type { DatabaseSync } from 'node:sqlite';

import { memoryTerms, relevantStoryExcerpt } from './story-excerpts.js';

const RECALL_LIMIT = 4;
const RECENT_FALLBACK_LIMIT = 3;
const TERM_LIMIT = 32;

interface RecallTerm {
  readonly term: string;
  readonly weight: number;
}

export interface HistoricalEvidence {
  readonly evidenceId?: string;
  readonly recallRunId?: string;
  readonly chapterId: string;
  readonly chapterTitle: string;
  readonly versionId: string;
  readonly blockId: string;
  readonly excerpt: string;
  readonly relevance: number;
  readonly authorBound?: boolean;
}

interface StoryMemoryRecall {
  readonly chapterIds: readonly string[];
  readonly evidence: readonly HistoricalEvidence[];
}

export function weightedTerms(
  db: DatabaseSync,
  projectId: string,
  chapterId: string,
  priorChapterIds: readonly string[],
  query: string,
  queryOnly = false,
): RecallTerm[] {
  const result = new Map<string, number>();
  function add(value: string, weight: number) {
    const term = value.toLowerCase().trim();
    if (term.length < 2 || term.length > 120) return;
    result.set(term, Math.max(result.get(term) ?? 0, weight));
  }
  for (const term of memoryTerms(query)) add(term, 1);
  for (const term of query.match(/[\p{Script=Han}]{2,20}|[a-z0-9]{3,40}/giu) ?? []) {
    add(term, 3);
  }
  const entities = db
    .prepare(
      `SELECT id, name, aliases_json AS aliasesJson FROM entities
       WHERE project_id = ? AND status = 'active' ORDER BY id`,
    )
    .all(projectId)
    .map((row) => {
      const aliases: unknown = JSON.parse(String(row.aliasesJson));
      return {
        id: String(row.id),
        names: [
          String(row.name),
          ...(Array.isArray(aliases)
            ? aliases.filter((alias): alias is string => typeof alias === 'string')
            : []),
        ],
      };
    });
  const linked = new Set<string>(
    queryOnly
      ? []
      : db
          .prepare(
            `SELECT DISTINCT link.entity_id AS id
       FROM scene_beat_entities link JOIN scene_beats beat ON beat.id = link.scene_beat_id
       WHERE link.project_id = ? AND beat.project_id = ? AND beat.chapter_id = ? AND beat.deleted_at IS NULL`,
          )
          .all(projectId, projectId, chapterId)
          .map((row) => String(row.id)),
  );
  // An ambiguous alias is not enough to infer identity. An explicit SceneBeat link disambiguates it.
  const owners = new Map<string, Set<string>>();
  for (const entity of entities) {
    for (const name of entity.names) {
      const normalized = name.toLowerCase().trim();
      const ids = owners.get(normalized) ?? new Set<string>();
      ids.add(entity.id);
      owners.set(normalized, ids);
    }
  }
  const lowerQuery = query.toLowerCase();
  for (const entity of entities) {
    if (
      entity.names.some((name) => {
        const normalized = name.toLowerCase().trim();
        return (
          normalized.length >= 2 &&
          owners.get(normalized)?.size === 1 &&
          lowerQuery.includes(normalized)
        );
      })
    ) {
      linked.add(entity.id);
    }
  }
  for (const entity of entities) {
    if (linked.has(entity.id)) {
      for (const name of entity.names) {
        if (owners.get(name.toLowerCase().trim())?.size === 1) add(name, 6);
      }
    }
  }
  // Related characters can contribute retrieval anchors, but only from a relation supported by a
  // still-current final version of an earlier chapter. The end is exclusive, even when
  // that chapter is outside the author's selected search range.
  if (linked.size > 0) {
    const related = db
      .prepare(
        `SELECT DISTINCT CASE WHEN rel.from_character_id IN (SELECT value FROM json_each(?))
         THEN rel.to_character_id ELSE rel.from_character_id END AS id
       FROM character_relationships rel
       JOIN chapters ch ON ch.id = rel.valid_from_chapter_id AND ch.final_version_id = rel.source_version_id
       JOIN json_each(?) prior ON prior.value = ch.id
       WHERE rel.project_id = ? AND rel.record_status <> 'invalid'
         AND (rel.valid_until_chapter_id IS NULL OR EXISTS (
           SELECT 1 FROM chapters ending
           JOIN volumes ev ON ev.id = ending.volume_id
           JOIN chapters target ON target.id = ?
           JOIN volumes tv ON tv.id = target.volume_id
           WHERE ending.id = rel.valid_until_chapter_id
             AND ev.project_id = rel.project_id AND tv.project_id = rel.project_id
             AND ending.deleted_at IS NULL AND ev.deleted_at IS NULL
             AND target.deleted_at IS NULL AND tv.deleted_at IS NULL
             AND (tv.order_key, target.order_key) < (ev.order_key, ending.order_key)
         ))
         AND (rel.from_character_id IN (SELECT value FROM json_each(?))
           OR rel.to_character_id IN (SELECT value FROM json_each(?)))`,
      )
      .all(
        JSON.stringify([...linked]),
        JSON.stringify(priorChapterIds),
        projectId,
        chapterId,
        JSON.stringify([...linked]),
        JSON.stringify([...linked]),
      );
    const relatedIds = new Set(related.map((row) => String(row.id)));
    for (const entity of entities) {
      if (relatedIds.has(entity.id)) {
        for (const name of entity.names) {
          if (owners.get(name.toLowerCase().trim())?.size === 1) add(name, 3);
        }
      }
    }
  }
  return rankTerms(result);
}

function rankTerms(weights: ReadonlyMap<string, number>): RecallTerm[] {
  return [...weights]
    .map(([term, weight]) => ({ term, weight }))
    .sort(
      (left, right) =>
        right.weight - left.weight ||
        right.term.length - left.term.length ||
        left.term.localeCompare(right.term, 'zh-CN'),
    )
    .slice(0, TERM_LIMIT);
}

interface ChapterDependency {
  readonly blockId: string | null;
  readonly chapterId: string;
  readonly description: string;
}

function chapterDependencies(
  db: DatabaseSync,
  projectId: string,
  chapterId: string,
): ChapterDependency[] {
  // Existing author links select earlier chapters even when their prose shares no vocabulary
  // with the current request. Eligibility/final-version checks are applied below before reading.
  const rows = db
    .prepare(
      `WITH active_foreshadowings AS (
       SELECT id FROM foreshadowings WHERE project_id = ? AND status <> 'cancelled'
         AND (reveal_from_chapter_id = ? OR reveal_by_chapter_id = ?
           OR id IN (SELECT foreshadowing_id FROM foreshadowing_chapters WHERE project_id = ? AND chapter_id = ?))
     ), related_foreshadowings AS (
       SELECT id FROM active_foreshadowings
       UNION
       SELECT relation.target_foreshadowing_id FROM foreshadowing_relations relation
       JOIN active_foreshadowings root ON root.id = relation.source_foreshadowing_id
       WHERE relation.project_id = ? AND relation.relation_kind IN ('depends_on', 'reinforces')
     )
     SELECT link.chapter_id AS id, item.title || ' ' || item.description AS description,
            link.evidence_block_id AS blockId FROM foreshadowing_chapters link
     JOIN related_foreshadowings related ON related.id = link.foreshadowing_id
     JOIN foreshadowings item ON item.id = related.id AND item.project_id = link.project_id AND item.status <> 'cancelled'
     WHERE link.project_id = ? AND link.role IN ('plant', 'reinforce', 'partial_reveal', 'reveal')
       AND (link.evidence_version_id IS NULL OR EXISTS (
         SELECT 1 FROM chapters ch JOIN versions v ON v.id=ch.final_version_id AND v.chapter_id=ch.id
         JOIN version_blocks b ON b.version_id=v.id
         WHERE ch.id=link.chapter_id AND ch.deleted_at IS NULL AND v.id=link.evidence_version_id
           AND b.logical_block_id=link.evidence_block_id AND b.content_hash=link.evidence_hash))
     UNION
     SELECT prerequisite.chapter_id AS id, prerequisite.title || ' ' || prerequisite.description AS description, NULL AS blockId FROM timeline_event_dependencies dependency
     JOIN timeline_events current_event ON current_event.id = dependency.event_id AND current_event.project_id = dependency.project_id
     JOIN timeline_events prerequisite ON prerequisite.id = dependency.dependency_event_id AND prerequisite.project_id = dependency.project_id
     WHERE dependency.project_id = ? AND current_event.chapter_id = ? AND current_event.status = 'active'
       AND prerequisite.status = 'active' AND prerequisite.chapter_id IS NOT NULL
     ORDER BY id, description, blockId`,
    )
    .all(
      projectId,
      chapterId,
      chapterId,
      projectId,
      chapterId,
      projectId,
      projectId,
      projectId,
      chapterId,
    );
  return rows.map((row) => ({
    chapterId: String(row.id),
    description: String(row.description),
    blockId: typeof row.blockId === 'string' ? row.blockId : null,
  }));
}

function extractEvidenceRows(
  rows: readonly Record<string, unknown>[],
  terms: readonly RecallTerm[],
  relevance: number,
): HistoricalEvidence[] {
  return rows.flatMap((row) => {
    if (typeof row.body !== 'string' || typeof row.blockId !== 'string') return [];
    const excerpt = relevantStoryExcerpt(row.body, terms);
    if (!excerpt) return [];
    return [
      {
        chapterId: String(row.chapterId),
        chapterTitle: String(row.chapterTitle),
        versionId: String(row.versionId),
        blockId: row.blockId,
        excerpt,
        relevance,
        // The production SQLite connection reads integers as bigint.
        ...(row.pinned === 1n || row.pinned === 1 ? { authorBound: true } : {}),
      },
    ];
  });
}

// Finalizing a chapter and rebuilding its derived digest are separate operations. In the interval
// that the digest is absent or stale, retain at most three recent, still-authoritative passages.
function recentFallbackEvidence(
  db: DatabaseSync,
  projectId: string,
  recent: readonly string[],
  terms: readonly RecallTerm[],
): HistoricalEvidence[] {
  const rows = db
    .prepare(
      `WITH recent AS MATERIALIZED (
       SELECT chapter.id, chapter.title, chapter.final_version_id AS version_id,
              CAST(prior.key AS INTEGER) AS position
       FROM json_each(?) prior
       JOIN chapters chapter ON chapter.id = prior.value AND chapter.deleted_at IS NULL
       JOIN volumes volume ON volume.id = chapter.volume_id AND volume.deleted_at IS NULL
       JOIN versions final ON final.id = chapter.final_version_id AND final.chapter_id = chapter.id
       WHERE volume.project_id = ? AND NOT EXISTS (
         SELECT 1 FROM story_digests digest
         WHERE digest.project_id = ? AND digest.scope_type = 'chapter' AND digest.scope_id = chapter.id
           AND digest.freshness = 'fresh' AND json_array_length(digest.source_version_ids_json) = 1
           AND json_extract(digest.source_version_ids_json, '$[0]') = chapter.final_version_id
       )
       ORDER BY position DESC LIMIT ?
     ), terms AS (
       SELECT json_extract(value, '$.term') AS term, json_extract(value, '$.weight') AS weight FROM json_each(?)
     ), candidates AS (
       SELECT recent.id AS chapter_id, recent.title, recent.version_id, recent.position,
              block.logical_block_id AS block_id, block.order_key,
              COALESCE((SELECT SUM(weight) FROM terms WHERE instr(CASE WHEN term GLOB '*[a-z]*' THEN lower(block.text) ELSE block.text END, term) > 0), 0) AS score
       FROM recent JOIN version_blocks block ON block.version_id = recent.version_id
       WHERE length(trim(block.text)) > 0
     ), ranked AS (
       SELECT *, ROW_NUMBER() OVER (PARTITION BY chapter_id ORDER BY score DESC, order_key DESC, block_id) AS choice
       FROM candidates
     )
     SELECT ranked.chapter_id AS chapterId, ranked.title AS chapterTitle, ranked.version_id AS versionId,
            ranked.block_id AS blockId, block.text AS body
     FROM ranked JOIN version_blocks block ON block.version_id = ranked.version_id AND block.logical_block_id = ranked.block_id
     WHERE choice = 1 ORDER BY ranked.position DESC`,
    )
    .all(
      JSON.stringify(recent),
      projectId,
      projectId,
      RECENT_FALLBACK_LIMIT,
      JSON.stringify(terms),
    );
  return extractEvidenceRows(rows, terms, 0.94);
}

/** Select bounded historical evidence, never mutable drafts, superseded versions or future prose. */
export function recallStoryMemory(
  db: DatabaseSync,
  projectId: string,
  chapterId: string,
  priorChapterIds: readonly string[],
  query: string,
): StoryMemoryRecall {
  if (priorChapterIds.length === 0) return { chapterIds: [], evidence: [] };
  const priorSet = new Set(priorChapterIds);
  const links = chapterDependencies(db, projectId, chapterId).filter((link) =>
    priorSet.has(link.chapterId),
  );
  // Explicit evidence competes for the same four slots as other dependencies.
  // Keep the author's chapter order and never duplicate a recent fallback.
  const pinned = links.filter((link) => link.blockId !== null);
  const pinnedIds = new Set(pinned.map((link) => link.chapterId));
  const older = priorChapterIds.filter(
    (id, index) => index < priorChapterIds.length - 12 || pinnedIds.has(id),
  );
  const olderSet = new Set(older);
  const dependencies = [
    ...new Set(links.map((link) => link.chapterId).filter((id) => olderSet.has(id))),
  ];
  const weights = new Map<string, number>(
    weightedTerms(db, projectId, chapterId, priorChapterIds, query).map(({ term, weight }) => [
      term,
      weight,
    ]),
  );
  // Author-provided dependency descriptions are retrieval keys, not additional story facts.
  // They help locate the exact scene rather than blindly copying a linked chapter's first line.
  const dependencyTerms = [
    ...new Set(links.flatMap((link) => memoryTerms(link.description))),
  ].slice(0, 12);
  for (const term of dependencyTerms) weights.set(term, Math.max(weights.get(term) ?? 0, 4));
  const terms = rankTerms(weights);
  const anchors = JSON.stringify(pinned.map(({ chapterId, blockId }) => [chapterId, blockId]));
  const recentEvidence = recentFallbackEvidence(
    db,
    projectId,
    priorChapterIds.slice(-12).filter((id) => !pinnedIds.has(id)),
    terms,
  );
  if (older.length === 0 || (terms.length === 0 && dependencies.length === 0)) {
    return { chapterIds: [], evidence: recentEvidence };
  }
  const rows = db
    .prepare(
      `WITH eligible AS (
       SELECT chapter.id, chapter.title, chapter.final_version_id AS version_id,
              CAST(old.key AS INTEGER) AS position,
              CASE WHEN chapter.id IN (SELECT value FROM json_each(?)) THEN 12 ELSE 0 END AS dependency_score
       FROM json_each(?) AS old
       JOIN chapters chapter ON chapter.id = old.value AND chapter.deleted_at IS NULL
       JOIN volumes volume ON volume.id = chapter.volume_id AND volume.deleted_at IS NULL
       JOIN versions final ON final.id = chapter.final_version_id AND final.chapter_id = chapter.id
       WHERE volume.project_id = ?
     ), terms AS (
       SELECT json_extract(value, '$.term') AS term, json_extract(value, '$.weight') AS weight FROM json_each(?)
     ), block_scores AS MATERIALIZED (
       SELECT eligible.id AS chapter_id, block.logical_block_id AS block_id, eligible.version_id,
              block.order_key, eligible.position, eligible.dependency_score,
              (eligible.id, block.logical_block_id) IN (
                SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?)
              ) AS pinned,
              COALESCE((SELECT SUM(weight) FROM terms WHERE instr(CASE WHEN term GLOB '*[a-z]*' THEN lower(block.text) ELSE block.text END, term) > 0), 0) AS lexical_score
       FROM eligible JOIN version_blocks block ON block.version_id = eligible.version_id
       WHERE length(trim(block.text)) > 0
     ), best_blocks AS (
       SELECT *, ROW_NUMBER() OVER (PARTITION BY chapter_id ORDER BY pinned DESC, lexical_score DESC, order_key, block_id) AS choice
       FROM block_scores WHERE lexical_score > 0 OR dependency_score > 0
     ), digest_scores AS (
       SELECT eligible.id AS chapter_id, eligible.position,
              COALESCE((SELECT SUM(weight) FROM terms WHERE instr(CASE WHEN term GLOB '*[a-z]*' THEN lower(digest.content) ELSE digest.content END, term) > 0), 0) AS lexical_score
       FROM eligible JOIN story_digests digest ON digest.scope_id = eligible.id
       WHERE digest.project_id = ? AND digest.scope_type = 'chapter' AND digest.freshness = 'fresh'
         AND json_array_length(digest.source_version_ids_json) = 1
         AND json_extract(digest.source_version_ids_json, '$[0]') = eligible.version_id
     ), ranked AS (
       SELECT chapter_id, position, lexical_score + dependency_score AS score, pinned FROM best_blocks WHERE choice = 1
       UNION ALL SELECT chapter_id, position, lexical_score, 0 AS pinned FROM digest_scores WHERE lexical_score > 0
     ), selected AS (
       SELECT chapter_id, MAX(pinned) AS pinned, MAX(score) AS score, MAX(position) AS position
       FROM ranked GROUP BY chapter_id ORDER BY pinned DESC, score DESC, position DESC, chapter_id LIMIT ?
     )
     SELECT selected.chapter_id AS chapterId, eligible.title AS chapterTitle, eligible.version_id AS versionId,
            best.block_id AS blockId, block.text AS body, best.pinned AS pinned
     FROM selected JOIN eligible ON eligible.id = selected.chapter_id
     LEFT JOIN best_blocks best ON best.chapter_id = eligible.id AND best.choice = 1
     LEFT JOIN version_blocks block ON block.version_id = best.version_id AND block.logical_block_id = best.block_id
     ORDER BY selected.pinned DESC, selected.score DESC, selected.position DESC, selected.chapter_id`,
    )
    .all(
      JSON.stringify(dependencies),
      JSON.stringify(older),
      projectId,
      JSON.stringify(terms),
      anchors,
      projectId,
      RECALL_LIMIT,
    );
  return {
    chapterIds: rows.map((row) => String(row.chapterId)),
    evidence: [...extractEvidenceRows(rows, terms, 0.98), ...recentEvidence],
  };
}

/** Do not let a generic supplemental search restore discarded prose from a finalized chapter. */
export function isCurrentSupplementalEvidence(
  item: {
    readonly chapterId: string | null;
    readonly sourceType: string;
    readonly targetId: string;
  },
  finalVersionIds: ReadonlyMap<string, string>,
): boolean {
  if (item.chapterId === null) return true;
  const finalVersion = finalVersionIds.get(item.chapterId);
  if (!finalVersion) return true;
  if (item.sourceType === 'draft') return false;
  return item.sourceType !== 'version' || item.targetId === finalVersion;
}
