import type { DatabaseSync } from 'node:sqlite';

export type ProjectCloneAction = 'clone-remap' | 'preserve' | 'drop' | 'regenerate' | 'identity';

const PROJECT_CLONE_POLICY = new Map<string, ProjectCloneAction>([
  ['schema_migrations', 'identity'],
  ['migration_journal', 'drop'],
  ['projects', 'identity'],
  ['volumes', 'clone-remap'],
  ['chapters', 'preserve'],
  ['trash_entries', 'preserve'],
  ['drafts', 'preserve'],
  ['draft_blocks', 'preserve'],
  ['draft_patch_log', 'preserve'],
  ['versions', 'preserve'],
  ['version_blocks', 'preserve'],
  // Publications point to the preserved chapter and version IDs, never to a project ID.
  ['publication_records', 'preserve'],
  ['backup_records', 'drop'],
  ['candidates', 'preserve'],
  ['candidate_blocks', 'preserve'],
  ['candidate_block_sources', 'preserve'],
  ['candidate_apply_checkpoints', 'preserve'],
  ['candidate_apply_records', 'preserve'],
  ['candidate_conflict_sets', 'preserve'],
  ['project_briefs', 'clone-remap'],
  ['plot_nodes', 'clone-remap'],
  ['scene_beats', 'clone-remap'],
  ['scene_beat_block_links', 'preserve'],
  ['entities', 'clone-remap'],
  ['canon_facts', 'clone-remap'],
  ['scene_beat_entities', 'clone-remap'],
  ['entity_states', 'clone-remap'],
  ['timeline_events', 'clone-remap'],
  ['timeline_event_entities', 'clone-remap'],
  ['timeline_event_dependencies', 'clone-remap'],
  ['knowledge_states', 'clone-remap'],
  ['character_relationships', 'clone-remap'],
  ['foreshadowings', 'clone-remap'],
  ['foreshadowing_chapters', 'clone-remap'],
  ['foreshadowing_relations', 'clone-remap'],
  ['character_arcs', 'clone-remap'],
  ['arc_milestones', 'clone-remap'],
  ['arc_milestone_dependencies', 'clone-remap'],
  ['arc_milestone_timeline_dependencies', 'clone-remap'],
  ['state_proposals', 'clone-remap'],
  ['ending_snapshots', 'regenerate'],
  ['derived_invalidations', 'regenerate'],
  ['scene_beat_link_rebind_queue', 'regenerate'],
  ['search_index_state', 'regenerate'],
  ['search_index_queue', 'regenerate'],
  ['fts_draft_blocks', 'regenerate'],
  ['fts_version_blocks', 'regenerate'],
  ['fts_entities', 'regenerate'],
  ['fts_research_notes', 'regenerate'],
  ['project_dictionary', 'preserve'],
  ['project_settings', 'preserve'],
  ['story_digests', 'regenerate'],
  ['project_journal_preferences', 'clone-remap'],
  ['project_journal_entries', 'clone-remap'],
  ['generation_runs', 'clone-remap'],
  // Historical review evidence survives a restore; the old project-bound authority
  // digest is intentionally retained, so a restored Candidate must be re-reviewed.
  ['candidate_semantic_reviews', 'clone-remap'],
  // Retain completed recall receipts and their usage for historical inspection. The
  // consent snapshot hashes the original project ID, so a clone must start a new
  // approved recall before reusing its references. Never re-sign these snapshots.
  ['semantic_memory_recalls', 'clone-remap'],
  ['generation_constraint_packages', 'preserve'],
  ['generation_result_refs', 'preserve'],
  ['generation_partial_buffers', 'drop'],
  ['generation_research_ref_sets', 'clone-remap'],
  ['generation_research_refs', 'clone-remap'],
  ['model_support_profiles', 'preserve'],
  ['model_evaluation_runs', 'clone-remap'],
  ['candidate_skeleton_revisions', 'preserve'],
  ['generation_input_sources', 'preserve'],
  ['candidate_source_mappings', 'preserve'],
  ['idea_cards', 'clone-remap'],
  ['idea_conversions', 'clone-remap'],
  ['state_proposal_batches', 'clone-remap'],
  ['validation_batches', 'clone-remap'],
  ['validation_issues', 'clone-remap'],
  ['validation_exceptions', 'clone-remap'],
  ['story_todos', 'clone-remap'],
  ['story_comments', 'clone-remap'],
  ['research_notes', 'clone-remap'],
  ['creative_studies', 'clone-remap'],
  ['study_chapters', 'preserve'],
  ['research_attachments', 'clone-remap'],
  ['research_links', 'clone-remap'],
  ['replace_plans', 'drop'],
  ['replace_plan_items', 'drop'],
  ['genre_rhythm_profiles', 'clone-remap'],
  ['writing_sessions', 'clone-remap'],
  ['backup_policies', 'clone-remap'],
  ['backup_failures', 'drop'],
  ['command_receipts', 'drop'],
  ['semantic_revision', 'regenerate'],
]);

function quoteIdentifier(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}

function schemaTables(database: DatabaseSync): readonly { name: string; sql: string | null }[] {
  return database
    .prepare(
      "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
    )
    .all()
    .map((row) => ({
      name: String(row.name),
      sql: row.sql === null || row.sql === undefined ? null : String(row.sql),
    }));
}

export function projectCloneTables(database: DatabaseSync): readonly string[] {
  const rows = schemaTables(database);
  const virtualRoots = rows
    .filter((row) => /^CREATE\s+VIRTUAL\s+TABLE\b/iu.test(row.sql ?? ''))
    .map((row) => row.name);
  const tables = rows
    .map((row) => row.name)
    .filter((name) => !virtualRoots.some((root) => name !== root && name.startsWith(`${root}_`)))
    .sort((left, right) => left.localeCompare(right, 'en'));
  const unknown = tables.filter((table) => !PROJECT_CLONE_POLICY.has(table));
  if (unknown.length > 0) {
    throw new Error(`PROJECT_CLONE_POLICY_INCOMPLETE unknown=${unknown.join(',')}`);
  }
  return tables;
}

export function projectCloneAction(table: string): ProjectCloneAction {
  const action = PROJECT_CLONE_POLICY.get(table);
  if (!action) throw new Error(`PROJECT_CLONE_POLICY_INCOMPLETE unknown=${table}`);
  return action;
}

function deleteAll(database: DatabaseSync, available: ReadonlySet<string>, table: string): void {
  if (!available.has(table)) return;
  database.exec(`DELETE FROM ${quoteIdentifier(table)}`);
}

export function prepareProjectClone(database: DatabaseSync, timestamp: string): void {
  const available = new Set(projectCloneTables(database));

  deleteAll(database, available, 'replace_plan_items');
  deleteAll(database, available, 'replace_plans');
  deleteAll(database, available, 'generation_partial_buffers');
  deleteAll(database, available, 'scene_beat_link_rebind_queue');
  deleteAll(database, available, 'ending_snapshots');
  deleteAll(database, available, 'derived_invalidations');
  deleteAll(database, available, 'backup_failures');
  deleteAll(database, available, 'backup_records');
  deleteAll(database, available, 'migration_journal');
  deleteAll(database, available, 'command_receipts');
  deleteAll(database, available, 'semantic_revision');
  deleteAll(database, available, 'story_digests');

  for (const table of [
    'fts_draft_blocks',
    'fts_version_blocks',
    'fts_entities',
    'fts_research_notes',
  ]) {
    deleteAll(database, available, table);
  }
  deleteAll(database, available, 'search_index_queue');
  if (available.has('search_index_queue')) {
    // A clone has no derived rows at all. Seed the complete queue rather than
    // allowing a later incremental edit to make a partial index appear ready.
    const schema = available.has('schema_migrations')
      ? database.prepare('SELECT MAX(version) AS version FROM schema_migrations').get()
      : undefined;
    const sources = [
      ['draft', 'drafts'],
      ['version', 'versions'],
      ['entity', 'entities'],
      ['research', 'research_notes'],
    ] as const;
    for (const [source, table] of sources) {
      if (!available.has(table) || (source === 'research' && Number(schema?.version ?? 0) < 45))
        continue;
      database
        .prepare(
          `INSERT INTO search_index_queue(
            id, target_type, target_id, operation, status, attempt_count,
            last_error_code, created_at, updated_at
          )
          SELECT ? || id, ?, id, 'upsert', 'pending', 0, NULL, ?, ?
            FROM ${quoteIdentifier(table)}`,
        )
        .run(`clone-${source}-`, source, timestamp, timestamp);
    }
  }
  if (available.has('search_index_state')) {
    database
      .prepare(
        `UPDATE search_index_state
            SET status = 'stale',
                last_indexed_at = NULL,
                stale_at = ?,
                last_error_code = NULL,
                updated_at = ?
          WHERE singleton_id = 1`,
      )
      .run(timestamp, timestamp);
  }

  if (available.has('generation_runs')) {
    database
      .prepare(
        `UPDATE generation_runs
            SET status = 'cancelled',
                stage = 'cancelled',
                partial_status = CASE
                  WHEN partial_status = 'unavailable' THEN 'unavailable'
                  ELSE 'discarded'
                END,
                finished_at = COALESCE(finished_at, ?),
                error_code = NULL,
                retryable = NULL
          WHERE status IN ('queued', 'running')`,
      )
      .run(timestamp);
    database.exec(
      `UPDATE generation_runs
          SET partial_status = 'discarded'
        WHERE status NOT IN ('queued', 'running')
          AND partial_status IN ('available', 'saved')`,
    );
  }
}

export function remapProjectScopedDerivedIdentity(
  database: DatabaseSync,
  previousProjectId: string,
  nextProjectId: string,
): void {
  const available = new Set(projectCloneTables(database));
  if (available.has('generation_runs')) {
    database
      .prepare(
        `UPDATE generation_runs
            SET scope_id = ?
          WHERE scope_type = 'project' AND scope_id = ?`,
      )
      .run(nextProjectId, previousProjectId);
  }
  if (available.has('idea_cards')) {
    database
      .prepare(
        `UPDATE idea_cards
            SET source_context_json = json_set(source_context_json, '$.scopeId', ?)
          WHERE json_extract(source_context_json, '$.scopeType') = 'project'
            AND json_extract(source_context_json, '$.scopeId') = ?`,
      )
      .run(nextProjectId, previousProjectId);
  }
}

export function finalizeProjectClone(database: DatabaseSync, projectId: string): void {
  const available = new Set(projectCloneTables(database));
  if (!available.has('semantic_revision')) return;
  database
    .prepare(
      `INSERT INTO semantic_revision(project_id, revision)
       VALUES(?, 0)
       ON CONFLICT(project_id) DO UPDATE SET revision = 0`,
    )
    .run(projectId);
}
