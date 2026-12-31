import type { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { ModelEvaluationReportSchema, type ModelEvaluationReport } from '@worldforge/contracts';
import type { ProjectWorkspaceService } from './project-workspace.js';

/** Only bounded synthetic trial receipts; never provider settings, credentials or author text. */
export class ModelEvaluationHistory {
  constructor(private readonly workspace: ProjectWorkspaceService) {}

  save(report: ModelEvaluationReport, identity: string): Promise<void> {
    const parsed = ModelEvaluationReportSchema.parse(report);
    return this.workspace.writeProject(
      randomUUID(),
      parsed.projectId,
      (database) => writeModelEvaluationReceipt(database, parsed, identity),
      { operation: 'model-evaluation.receipt', report: parsed },
    );
  }

  get(projectId: string, evaluationId: string, identity?: string): ModelEvaluationReport | null {
    return this.workspace.readProject(projectId, (database) => {
      if (
        !database
          .prepare(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='model_evaluation_runs'",
          )
          .get()
      )
        return null;
      const row = database
        .prepare(
          `SELECT report_json, identity_hash FROM model_evaluation_runs
        WHERE project_id=? AND evaluation_id=?`,
        )
        .get(projectId, evaluationId);
      if (!row) return null;
      if (
        identity !== undefined &&
        row.identity_hash !== createHash('sha256').update(identity).digest('hex')
      ) {
        throw Object.assign(new Error('COMMON_CONFLICT_003'), { code: 'COMMON_CONFLICT_003' });
      }
      // Recovery copies remap relational ownership, never silently promote historical evidence.
      return ModelEvaluationReportSchema.parse({
        ...JSON.parse(String(row.report_json)),
        projectId,
      });
    });
  }

  list(projectId: string): ModelEvaluationReport[] {
    return this.workspace.readProject(projectId, (database) => {
      if (
        !database
          .prepare(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='model_evaluation_runs'",
          )
          .get()
      )
        return [];
      return database
        .prepare(
          `SELECT report_json FROM model_evaluation_runs WHERE project_id=? ORDER BY started_at DESC, evaluation_id LIMIT 100`,
        )
        .all(projectId)
        .map((row) =>
          ModelEvaluationReportSchema.parse({
            ...JSON.parse(String(row.report_json)),
            projectId,
          }),
        );
    });
  }
}

export interface ModelEvaluationCommit {
  readonly report: ModelEvaluationReport;
  readonly identity: string;
}

/** Joins the model support profile transaction; both writes commit or both roll back. */
export function writeModelEvaluationReceipt(
  database: DatabaseSync,
  report: ModelEvaluationReport,
  identity: string,
): void {
  const parsed = ModelEvaluationReportSchema.parse(report);
  const hash = createHash('sha256').update(identity).digest('hex');
  const result = database
    .prepare(
      `INSERT INTO model_evaluation_runs
    (evaluation_id, project_id, identity_hash, report_json, started_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(evaluation_id) DO UPDATE SET report_json=excluded.report_json,
    updated_at=excluded.updated_at WHERE model_evaluation_runs.project_id=excluded.project_id
    AND model_evaluation_runs.identity_hash=excluded.identity_hash`,
    )
    .run(
      parsed.evaluationId,
      parsed.projectId,
      hash,
      JSON.stringify(parsed),
      parsed.startedAt,
      parsed.finishedAt ?? new Date().toISOString(),
    );
  if (Number(result.changes) !== 1)
    throw Object.assign(new Error('COMMON_CONFLICT_003'), { code: 'COMMON_CONFLICT_003' });
}
