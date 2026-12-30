-- migration-policy: allow-unscoped-write
-- Candidate reviews are advisory derived results, never authoritative Final Versions.
CREATE TABLE candidate_semantic_reviews (
  run_id TEXT PRIMARY KEY REFERENCES generation_runs(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  candidate_id TEXT NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
  candidate_hash TEXT NOT NULL CHECK (length(candidate_hash) = 64),
  authority_hash TEXT NOT NULL CHECK (length(authority_hash) = 64),
  review_json TEXT NOT NULL CHECK (json_valid(review_json) AND json_type(review_json) = 'object'),
  reviewed_at TEXT NOT NULL
) STRICT;

CREATE INDEX idx_candidate_semantic_reviews_candidate
ON candidate_semantic_reviews(project_id, chapter_id, candidate_id, reviewed_at DESC, run_id DESC);

CREATE TRIGGER candidate_semantic_review_requires_owned_source
BEFORE INSERT ON candidate_semantic_reviews
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM generation_runs run
    JOIN candidates candidate ON candidate.id = NEW.candidate_id
    JOIN chapters chapter ON chapter.id = candidate.chapter_id
    JOIN volumes volume ON volume.id = chapter.volume_id
    JOIN generation_input_sources source ON source.run_id = run.id
    WHERE run.id = NEW.run_id AND run.run_type = 'validate'
      AND run.prompt_id = 'worldforge.candidate-review'
      AND run.project_id = NEW.project_id AND run.chapter_id = NEW.chapter_id
      AND run.status IN ('queued', 'running')
      AND candidate.chapter_id = NEW.chapter_id AND volume.project_id = NEW.project_id
      AND candidate.candidate_type <> 'skeleton' AND candidate.status = 'pending'
      AND candidate.content_hash = NEW.candidate_hash
      AND source.source_type = 'candidate' AND source.source_id = candidate.id
      AND source.content_hash = NEW.candidate_hash
  ) THEN RAISE(ABORT, 'CANDIDATE_SEMANTIC_REVIEW_SCOPE_INVALID') END;
END;

ALTER TABLE generation_result_refs RENAME TO generation_result_refs_legacy_0039;

CREATE TABLE generation_result_refs (
  run_id TEXT NOT NULL REFERENCES generation_runs(id) ON DELETE CASCADE,
  result_type TEXT NOT NULL CHECK (
    result_type IN (
      'candidate', 'state_proposal_batch', 'validation_batch', 'idea_card', 'journal_entry', 'candidate_semantic_review'
    )
  ),
  result_id TEXT NOT NULL,
  candidate_kind TEXT CHECK (candidate_kind IN ('prose', 'skeleton')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (run_id, result_type, result_id),
  CHECK (
    (result_type = 'candidate' AND candidate_kind IS NOT NULL)
    OR (result_type <> 'candidate' AND candidate_kind IS NULL)
  )
) STRICT;

INSERT INTO generation_result_refs(
  run_id, result_type, result_id, candidate_kind, created_at
)
SELECT run_id, result_type, result_id, candidate_kind, created_at
  FROM generation_result_refs_legacy_0039;

DROP TABLE generation_result_refs_legacy_0039;

CREATE TRIGGER generation_candidate_ref_requires_owned_candidate
BEFORE INSERT ON generation_result_refs
WHEN NEW.result_type = 'candidate'
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM candidates candidate
     WHERE candidate.id = NEW.result_id
       AND candidate.generation_run_id = NEW.run_id
  ) THEN RAISE(ABORT, 'GENERATION_CANDIDATE_REF_INVALID') END;
END;

CREATE TRIGGER generation_state_batch_ref_requires_owned_batch
BEFORE INSERT ON generation_result_refs
WHEN NEW.result_type = 'state_proposal_batch'
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM state_proposal_batches batch
     WHERE batch.id = NEW.result_id
       AND batch.generation_run_id = NEW.run_id
  ) THEN RAISE(ABORT, 'GENERATION_STATE_BATCH_REF_INVALID') END;
END;

CREATE TRIGGER generation_validation_batch_ref_requires_owned_batch
BEFORE INSERT ON generation_result_refs
WHEN NEW.result_type = 'validation_batch'
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM validation_batches batch
     WHERE batch.id = NEW.result_id
       AND batch.generation_run_id = NEW.run_id
  ) THEN RAISE(ABORT, 'GENERATION_VALIDATION_BATCH_REF_INVALID') END;
END;

CREATE TRIGGER generation_idea_ref_requires_owned_idea
BEFORE INSERT ON generation_result_refs
WHEN NEW.result_type = 'idea_card'
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM idea_cards idea
     WHERE idea.id = NEW.result_id
       AND idea.generation_run_id = NEW.run_id
  ) THEN RAISE(ABORT, 'GENERATION_IDEA_REF_INVALID') END;
END;

CREATE TRIGGER generation_journal_ref_requires_owned_entry
BEFORE INSERT ON generation_result_refs
WHEN NEW.result_type = 'journal_entry'
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM project_journal_entries entry
     JOIN generation_runs run ON run.id = NEW.run_id
     WHERE entry.id = NEW.result_id
       AND entry.project_id = run.project_id
       AND entry.generation_run_id = NEW.run_id
       AND run.run_type = 'journal_summarize'
       AND run.scope_type = 'project'
       AND run.scope_id = entry.project_id
  ) THEN RAISE(ABORT, 'GENERATION_JOURNAL_REF_INVALID') END;
END;

CREATE TRIGGER generation_candidate_semantic_review_ref_requires_owned_review
BEFORE INSERT ON generation_result_refs
WHEN NEW.result_type = 'candidate_semantic_review'
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM candidate_semantic_reviews review
    WHERE review.run_id = NEW.result_id AND review.run_id = NEW.run_id
  ) THEN RAISE(ABORT, 'GENERATION_CANDIDATE_SEMANTIC_REVIEW_REF_INVALID') END;
END;

UPDATE projects SET schema_version = 39;
