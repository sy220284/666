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
import { analyzeReaderRhythm, type RhythmBeatEvidence } from './reader-rhythm-evidence.js';

const systemClock: DatabaseClock = { now: () => new Date() };
const MINIMUM_DENSITY_SAMPLE_CHARACTERS = 1_000;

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
  readonly excitementMinPer1000: number;
  readonly excitementMaxPer1000: number;
  readonly hookEnabled: number | bigint;
  readonly goldenThreeEnabled: number | bigint;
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
              excitement_min_per_1000 AS excitementMinPer1000,
              excitement_max_per_1000 AS excitementMaxPer1000,
              hook_enabled AS hookEnabled, golden_three_enabled AS goldenThreeEnabled,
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
    hookEnabled: Boolean(row.hookEnabled),
    goldenThreeEnabled: Boolean(row.goldenThreeEnabled),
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
    `SELECT id, text, block_type AS blockType FROM draft_blocks WHERE draft_id = ?
       ORDER BY order_key, id`,
  );
  const sceneBeats = database.prepare(
    `SELECT id, title, goal, core_conflict AS coreConflict, expected_result AS expectedResult,
            beat_type AS beatType
       FROM scene_beats
      WHERE project_id = ? AND chapter_id = ? AND deleted_at IS NULL
      ORDER BY order_key, id`,
  );
  const sceneLinks = database.prepare(
    `SELECT link.scene_beat_id AS beatId, link.draft_block_id AS blockId
       FROM scene_beat_block_links link
       JOIN scene_beats beat ON beat.id = link.scene_beat_id
       JOIN draft_blocks block ON block.id = link.draft_block_id
      WHERE beat.project_id = ? AND beat.chapter_id = ? AND beat.deleted_at IS NULL
        AND block.draft_id = ?`,
  );
  const sceneReveals = database.prepare(
    `SELECT COUNT(DISTINCT f.id) AS count
       FROM foreshadowing_chapters relation
       JOIN foreshadowings f ON f.id = relation.foreshadowing_id
                             AND f.project_id = relation.project_id
      WHERE relation.project_id = ? AND relation.chapter_id = ?
        AND ((relation.role = 'partial_reveal' AND f.status IN ('partially_revealed', 'revealed'))
             OR (relation.role = 'reveal' AND f.status = 'revealed'))`,
  );
  const previousOutcomes = new Set<string>();
  const chapters = chapterRows.map((chapter, index) => {
    const blocks = chapter.activeDraftId
      ? sqliteResult<
          Array<{ readonly id: string; readonly text: string; readonly blockType: string }>
        >(draftBlocks.all(chapter.activeDraftId))
      : [];
    const characterCount = blocks.reduce(
      (total, block) => total + Array.from(block.text).length,
      0,
    );
    const proseBlocks = blocks.filter(
      (block) => block.blockType === 'paragraph' || block.blockType === 'dialogue',
    );
    const textById = new Map(proseBlocks.map((block) => [block.id, block.text]));
    const links = chapter.activeDraftId
      ? sqliteResult<Array<{ readonly beatId: string; readonly blockId: string }>>(
          sceneLinks.all(projectId, chapter.chapterId, chapter.activeDraftId),
        )
      : [];
    const linkedByBeat = new Map<string, string[]>();
    for (const link of links) {
      const text = textById.get(link.blockId);
      if (text === undefined) continue;
      const existing = linkedByBeat.get(link.beatId) ?? [];
      existing.push(text);
      linkedByBeat.set(link.beatId, existing);
    }
    const beats = sqliteResult<
      Array<Omit<RhythmBeatEvidence, 'linkedTexts'> & { readonly id: string }>
    >(sceneBeats.all(projectId, chapter.chapterId)).map((beat) => ({
      ...beat,
      linkedTexts: linkedByBeat.get(beat.id) ?? [],
    }));
    const reveal = sqliteResult<{ readonly count: number | bigint }>(
      sceneReveals.get(projectId, chapter.chapterId),
    );
    const analysis = analyzeReaderRhythm(
      proseBlocks.map((block) => block.text),
      beats,
      Number(reveal.count),
      previousOutcomes,
    );
    for (const outcome of analysis.outcomeKeys) previousOutcomes.add(outcome);
    return {
      chapterId: chapter.chapterId,
      title: chapter.title,
      ordinal: index + 1,
      inGoldenThree: activeProfile.goldenThreeEnabled && index < 3,
      characterCount,
      excitementBeatCount: analysis.matchedTurningPointCount,
      excitementPer1000:
        characterCount === 0 ? 0 : (analysis.matchedTurningPointCount * 1_000) / characterCount,
      endingHookDetected: analysis.readerEvidence.hook.status === 'candidate',
      readerEvidence: analysis.readerEvidence,
    };
  });
  const readingPromise = sqliteResult<{ readonly readingPromise: string } | undefined>(
    database
      .prepare('SELECT reading_promise AS readingPromise FROM project_briefs WHERE project_id = ?')
      .get(projectId),
  )?.readingPromise.trim();
  const suggestions: RhythmDashboard['suggestions'][number][] = [];
  if (activeProfile.enabled) {
    for (const chapter of chapters) {
      if (chapter.characterCount === 0) continue;
      const evidence = chapter.readerEvidence;
      if (
        chapter.characterCount >= MINIMUM_DENSITY_SAMPLE_CHARACTERS &&
        chapter.excitementBeatCount > 0 &&
        (chapter.excitementPer1000 < activeProfile.excitementMinPer1000 ||
          chapter.excitementPer1000 > activeProfile.excitementMaxPer1000)
      ) {
        suggestions.push({
          suggestionId: `density:${chapter.chapterId}`,
          chapterId: chapter.chapterId,
          kind: 'excitement_density',
          priority: 'P3',
          message: `当前稿关联文字命中的转折结果约 ${chapter.excitementPer1000.toFixed(2)}/千字，超出当前参考区间。请结合兑现效果判断，不必按数量补写。`,
          evidence: [
            `${chapter.excitementBeatCount} 个文字命中的独立转折、高潮或收束结果`,
            `${chapter.characterCount} 字`,
            ...evidence.outcomeEvidence,
          ],
        });
      }
      if (
        evidence.plannedOutcomeCount > evidence.matchedOutcomeCount ||
        (evidence.tensionBeatCount > 0 && evidence.matchedOutcomeCount === 0)
      ) {
        suggestions.push({
          suggestionId: `outcome:${chapter.chapterId}`,
          chapterId: chapter.chapterId,
          kind: 'unverified_outcome',
          priority: 'P3',
          message:
            '已记录的冲突或预期结果尚不能由关联正文充分核对。请确认读者获得了哪些新信息、局面变化或情绪兑现；铺垫本身不算爽点。',
          evidence: [
            `冲突场景 ${evidence.tensionBeatCount} 个`,
            `独立预期结果 ${evidence.plannedOutcomeCount} 个，其中已关联正文 ${evidence.linkedOutcomeCount} 个，文字命中 ${evidence.matchedOutcomeCount} 个`,
          ],
        });
      }
      if (evidence.repeatedOutcomeCount > 0) {
        suggestions.push({
          suggestionId: `repeat:${chapter.chapterId}`,
          chapterId: chapter.chapterId,
          kind: 'repeated_outcome',
          priority: 'P3',
          message:
            '当前或前文章节存在重复的预期结果表述。请检查是否只是重复推进同一个目标，还是有必要的铺垫、衔接或新变化。',
          evidence: [`${evidence.repeatedOutcomeCount} 个相同的预期结果表述`],
        });
      }
      if (activeProfile.hookEnabled && evidence.hook.status === 'uncertain') {
        suggestions.push({
          suggestionId: `hook:${chapter.chapterId}`,
          chapterId: chapter.chapterId,
          kind: 'ending_hook',
          priority: 'P3',
          message: evidence.hook.reason,
          evidence: [`章末原文：「${evidence.hook.excerpt}」`],
        });
      }
      if (
        chapter.inGoldenThree &&
        (evidence.goalBeatCount === 0 ||
          evidence.tensionBeatCount === 0 ||
          evidence.matchedOutcomeCount === 0)
      ) {
        suggestions.push({
          suggestionId: `golden:${chapter.chapterId}`,
          chapterId: chapter.chapterId,
          kind: 'golden_three',
          priority: 'P3',
          message:
            '开篇的目标、阻碍或局面变化还缺少完整的局部证据。请核对核心阅读期待是否清楚，以及本章是否给出了继续阅读的理由。',
          evidence: [
            `第 ${chapter.ordinal} 个有效章节`,
            `目标场景 ${evidence.goalBeatCount} 个，冲突场景 ${evidence.tensionBeatCount} 个，预期结果文字命中 ${evidence.matchedOutcomeCount} 个`,
            ...(readingPromise
              ? [`作者设定的阅读期待：${readingPromise}`.slice(0, 500)]
              : ['作品核心尚未记录阅读期待，依据作者创作意图判断即可']),
          ],
        });
      }
    }
    if (today.manualNetCharacters < activeProfile.targetDailyCharacters) {
      suggestions.push({
        suggestionId: `pace:${today.day}`,
        chapterId: null,
        kind: 'update_pace',
        priority: 'P3',
        message: `今日人工净增 ${today.manualNetCharacters} 字，目标 ${activeProfile.targetDailyCharacters} 字。`,
        evidence: ['仅统计 manual_edit', `${today.effectiveSeconds} 秒有效输入时间`],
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
              SET enabled = ?, excitement_min_per_1000 = ?,
                  excitement_max_per_1000 = ?, hook_enabled = ?,
                  golden_three_enabled = ?, target_daily_characters = ?,
                  idle_threshold_seconds = ?, time_zone = ?, updated_at = ?
            WHERE project_id = ?`,
        )
        .run(
          input.enabled ? 1 : 0,
          input.excitementMinPer1000,
          input.excitementMaxPer1000,
          input.hookEnabled ? 1 : 0,
          input.goldenThreeEnabled ? 1 : 0,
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
