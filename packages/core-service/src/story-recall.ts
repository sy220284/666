import type { DatabaseSync } from 'node:sqlite';

import { memoryTerms } from './story-excerpts.js';

export function recallEarlierChapters(
  db: DatabaseSync,
  projectId: string,
  older: readonly string[],
  query: string,
): string[] {
  if (!older.length) return [];
  const terms = memoryTerms(query);
  if (!terms.length) return [];
  const matches = db
    .prepare(
      `SELECT d.scope_id AS chapterId, COUNT(*) AS matches
       FROM json_each(?) AS eligible
       JOIN story_digests AS d ON d.scope_id = eligible.value
       JOIN chapters AS c ON c.id = d.scope_id
       JOIN json_each(?) AS term ON instr(lower(d.content), term.value) > 0
      WHERE d.project_id = ? AND d.scope_type = 'chapter' AND d.freshness = 'fresh'
        AND json_extract(d.source_version_ids_json, '$[0]') = c.final_version_id
      GROUP BY d.scope_id, eligible.key
      ORDER BY matches DESC, eligible.key DESC LIMIT 4`,
    )
    .all(JSON.stringify(older), JSON.stringify(terms), projectId);
  return matches.map((row) => String(row.chapterId));
}
