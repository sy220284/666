import type { DatabaseSync } from 'node:sqlite';

import {
  GenreRhythmProfileSchema,
  RhythmDashboardSchema,
  RhythmProfileUpdateInputSchema,
  type GenreRhythmProfile,
  type RhythmDashboard,
  type RhythmProfileUpdateInput,
} from '@worldforge/contracts';

import type { DatabaseClock } from './database/index.js';
import type { ProjectWorkspaceService } from './project-workspace.js';
import { DEFAULT_RHYTHM_PROFILE, ensureRhythmProfile } from './writing-metrics.js';
import { sqliteResult } from './database/sqlite-result.js';

const systemClock: DatabaseClock = { now: () => new Date() };

export type RhythmServiceErrorCode =
  'RHYTHM_NOT_FOUND' | 'RHYTHM_INVALID' | 'RHYTHM_AUTHOR_REQUIRED';

export class RhythmServiceError extends Error {
  readonly code: RhythmServiceErrorCode;
  constructor(code: RhythmServiceErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'RhythmServiceError';
    this.code = code;
  }
}

interface ProfileRow {
  readonly projectId: string;
  readonly channel: string;
  readonly enabled: number | bigint;
  readonly targetDailyCharacters: number | bigint;
  readonly idleThresholdSeconds: number | bigint;
  readonly timeZone: string;
  readonly statisticsStartedAt: string;
  readonly updatedAt: string;
}

function defaultProfile(database: DatabaseSync, projectId: string): GenreRhythmProfile {
  const project = database
    .prepare(
      `SELECT channel, created_at AS createdAt
         FROM projects WHERE id = ?`,
    )
    .get(projectId) as { readonly channel: string; readonly createdAt: string } | undefined;
  if (!project) throw new RhythmServiceError('RHYTHM_NOT_FOUND', 'Rhythm project not found.');
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  return GenreRhythmProfileSchema.parse({
    projectId,
    channel: project.channel,
    ...DEFAULT_RHYTHM_PROFILE,
    timeZone,
    statisticsStartedAt: project.createdAt,
    updatedAt: project.createdAt,
  });
}

function profile(database: DatabaseSync, projectId: string): GenreRhythmProfile {
  const row = database
    .prepare(
      `SELECT project_id AS projectId, channel, enabled,
              target_daily_characters AS targetDailyCharacters,
              idle_threshold_seconds AS idleThresholdSeconds, time_zone AS timeZone,
              statistics_started_at AS statisticsStartedAt, updated_at AS updatedAt
         FROM genre_rhythm_profiles WHERE project_id = ?`,
    )
    .get(projectId) as ProfileRow | undefined;
  if (!row) return defaultProfile(database, projectId);
  return GenreRhythmProfileSchema.parse({
    ...row,
    enabled: Boolean(row.enabled),
    targetDailyCharacters: Number(row.targetDailyCharacters),
    idleThresholdSeconds: Number(row.idleThresholdSeconds),
  });
}

function dayKey(date: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);
  } catch (error) {
    throw new RhythmServiceError('RHYTHM_INVALID', 'The rhythm time zone is invalid.', {
      cause: error,
    });
  }
}

function dashboard(database: DatabaseSync, projectId: string, now: Date): RhythmDashboard {
  const activeProfile = profile(database, projectId);
  const rows = sqliteResult<
    Array<{
      readonly totalCharacters: number | bigint;
      readonly totalSeconds: number | bigint;
      readonly day: string;
      readonly manualNetCharacters: number | bigint;
      readonly effectiveSeconds: number | bigint;
    }>
  >(
    database
      .prepare(
        `SELECT day_key AS day,
                SUM(net_characters) AS manualNetCharacters,
                SUM(active_seconds) AS effectiveSeconds,
                SUM(SUM(net_characters)) OVER () AS totalCharacters,
                SUM(SUM(active_seconds)) OVER () AS totalSeconds
           FROM writing_sessions WHERE project_id = ?
          GROUP BY day_key ORDER BY day_key DESC LIMIT 366`,
      )
      .all(projectId),
  );
  const days = rows.map((row) => ({
    day: row.day,
    manualNetCharacters: Number(row.manualNetCharacters),
    effectiveSeconds: Number(row.effectiveSeconds),
  }));
  const todayKey = dayKey(now, activeProfile.timeZone);
  const today = days.find((day) => day.day === todayKey) ?? {
    day: todayKey,
    manualNetCharacters: 0,
    effectiveSeconds: 0,
  };
  const chapterRows = sqliteResult<
    Array<{
      readonly chapterId: string;
      readonly title: string;
      readonly activeDraftId: string | null;
    }>
  >(
    database
      .prepare(
        `SELECT chapter.id AS chapterId, chapter.title,
              chapter.active_draft_id AS activeDraftId
         FROM chapters chapter
         JOIN volumes volume ON volume.id = chapter.volume_id
        WHERE volume.project_id = ?
          AND chapter.deleted_at IS NULL AND volume.deleted_at IS NULL
        ORDER BY volume.order_key, chapter.order_key, chapter.id`,
      )
      .all(projectId),
  );
  const draftBlocks = database.prepare(
    `SELECT text FROM draft_blocks WHERE draft_id = ?
       ORDER BY order_key, id`,
  );
  const chapters = chapterRows.map((chapter, index) => {
    const blocks = chapter.activeDraftId
      ? sqliteResult<Array<{ readonly text: string }>>(draftBlocks.all(chapter.activeDraftId))
      : [];
    const characterCount = blocks.reduce(
      (total, block) => total + Array.from(block.text).length,
      0,
    );
    return {
      chapterId: chapter.chapterId,
      title: chapter.title,
      ordinal: index + 1,
      characterCount,
    };
  });
  const suggestions: RhythmDashboard['suggestions'][number][] = [];
  if (activeProfile.enabled) {
    if (today.manualNetCharacters < activeProfile.targetDailyCharacters) {
      suggestions.push({
        suggestionId: `pace:${today.day}`,
        chapterId: null,
        kind: 'update_pace',
        priority: 'P3',
        message: `今日人工净增 ${today.manualNetCharacters} 字，目标 ${activeProfile.targetDailyCharacters} 字。`,
        evidence: ['仅统计手动编辑', `${today.effectiveSeconds} 秒有效输入时间`],
      });
    }
  }
  return RhythmDashboardSchema.parse({
    projectId,
    profile: activeProfile,
    today,
    cumulativeManualNetCharacters: Number(rows[0]?.totalCharacters ?? 0),
    cumulativeEffectiveSeconds: Number(rows[0]?.totalSeconds ?? 0),
    days,
    chapters,
    suggestions,
    calculatedAt: now.toISOString(),
  });
}

export class RhythmService {
  readonly #workspace: ProjectWorkspaceService;
  readonly #clock: DatabaseClock;

  constructor(
    workspace: ProjectWorkspaceService,
    options: { readonly clock?: DatabaseClock } = {},
  ) {
    this.#workspace = workspace;
    this.#clock = options.clock ?? systemClock;
  }

  get(_requestId: string, projectId: string): Promise<RhythmDashboard> {
    return Promise.resolve(
      this.#workspace.readProject(projectId, (database) =>
        dashboard(database, projectId, this.#clock.now()),
      ),
    );
  }

  run(requestId: string, projectId: string): Promise<RhythmDashboard> {
    return this.#workspace.writeProject(requestId, projectId, (database) => {
      const now = this.#clock.now();
      ensureRhythmProfile(database, projectId, now.toISOString());
      return dashboard(database, projectId, now);
    });
  }

  updateProfile(requestId: string, raw: RhythmProfileUpdateInput): Promise<RhythmDashboard> {
    const input = RhythmProfileUpdateInputSchema.parse(raw);
    if (input.authority !== 'author') {
      throw new RhythmServiceError(
        'RHYTHM_AUTHOR_REQUIRED',
        'Only the author may update rhythm guidance.',
      );
    }
    dayKey(this.#clock.now(), input.timeZone);
    return this.#workspace.writeProject(requestId, input.projectId, (database) => {
      const now = this.#clock.now();
      ensureRhythmProfile(database, input.projectId, now.toISOString());
      database
        .prepare(
          `UPDATE genre_rhythm_profiles
              SET enabled = ?, target_daily_characters = ?,
                  idle_threshold_seconds = ?, time_zone = ?, updated_at = ?
            WHERE project_id = ?`,
        )
        .run(
          input.enabled ? 1 : 0,
          input.targetDailyCharacters,
          input.idleThresholdSeconds,
          input.timeZone,
          now.toISOString(),
          input.projectId,
        );
      return dashboard(database, input.projectId, now);
    });
  }
}
