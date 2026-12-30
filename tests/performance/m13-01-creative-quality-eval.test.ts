import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

import {
  GenerationRequestSchema,
  ProviderConfigSchema,
  SkeletonCandidateOutputSchema,
  type ConstraintPackage,
  type GenerationRequest,
  type ProviderConfig,
  type SkeletonCandidateOutput,
} from '@worldforge/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { HardenedConstraintPackageService } from '../../packages/core-service/src/constraint-package-hardening.js';
import {
  assertGenerationContextFits,
  generationConstraintBudget,
} from '../../packages/core-service/src/generation-limits.js';
import { createProviderAdapter } from '../../packages/core-service/src/provider-adapter-runtime.js';
import { SceneBeatService } from '../../packages/core-service/src/scene-beat.js';
import { memoryTerms } from '../../packages/core-service/src/story-excerpts.js';
import {
  hasSufficientStyleText,
  measureStyle,
  styleDeviations,
} from '../../packages/core-service/src/style-analysis.js';
import { serializeConstraintPackage } from '../../packages/prompts/src/constraint-package-serializer.js';
import { chapterPrompt, chapterPromptV1 } from '../../packages/prompts/src/registry.js';
import {
  cleanupContinuityHarnesses,
  closeContinuityHarness,
  createContinuityHarness,
  hardeningClock,
  type ContinuityHarness,
} from '../integration/continuity-hardening-harness.js';

interface RetrievalCase {
  readonly id: string;
  readonly query: string;
  readonly chapter: number;
  readonly needle: string;
  readonly legacyExpected: boolean;
  readonly currentExpected: boolean;
  readonly critical: boolean;
}

interface Fixture {
  readonly schemaVersion: 1;
  readonly fixtureSetVersion: string;
  readonly source: 'synthetic-public-test-data';
  readonly license: 'CC0-1.0';
  readonly containsPrivateData: false;
  readonly id: string;
  readonly chapterCount: number;
  readonly targetChapter: number;
  readonly character: {
    readonly name: string;
    readonly alias: string;
    readonly health: string;
    readonly unknownInformation: string;
  };
  readonly history: readonly {
    readonly chapter: number;
    readonly text: string;
    readonly digest?: string;
    readonly displacedText?: string;
  }[];
  readonly foreshadowing: {
    readonly plantedChapter: number;
    readonly title: string;
    readonly description: string;
  };
  readonly forbiddenEvidence: readonly string[];
  readonly retrievalCases: readonly RetrievalCase[];
  readonly authorPlan: SkeletonCandidateOutput;
  readonly proseControls: {
    readonly positive: string;
    readonly negative: string;
    readonly styleReference: string;
  };
  readonly humanRubric: readonly string[];
}

const fixturePath = 'evals/fixtures/common/m13-longform-creative-001.json';
const outputTokens = 1_024;
const timestamp = hardeningClock.now().toISOString();
const liveEnabled = process.env.WORLDFORGE_EVAL_LIVE === '1';

afterEach(cleanupContinuityHarnesses);

function hash(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

async function loadFixture(): Promise<Fixture> {
  const fixture = JSON.parse(await readFile(fixturePath, 'utf8')) as Fixture;
  if (
    fixture.schemaVersion !== 1 ||
    fixture.source !== 'synthetic-public-test-data' ||
    fixture.license !== 'CC0-1.0' ||
    fixture.containsPrivateData !== false
  ) {
    throw new Error('Only the committed synthetic CC0 fixture is permitted.');
  }
  SkeletonCandidateOutputSchema.parse(fixture.authorPlan);
  return fixture;
}

async function seedFixture(harness: ContinuityHarness, fixture: Fixture) {
  const project = await harness.workspace.create(
    randomUUID(),
    { name: '公开合成创作评测', channel: '悬疑长篇', initialStructure: 'blank' },
    harness.parent,
  );
  const projectId = project.projectId;
  const chapterIds = Array.from({ length: fixture.chapterCount }, () => randomUUID());
  const chapter = (index: number) => chapterIds[index - 1]!;
  const target = chapter(fixture.targetChapter);
  const versionIds = new Map<number, string>();
  // Real migrated project database, sparse synthetic final chapters. Empty intervening chapters
  // model temporal distance, not a claimed 5-million-word stress test.
  await harness.workspace.writeProject(randomUUID(), projectId, (db) => {
    const volumeId = randomUUID();
    db.prepare(
      `INSERT INTO volumes(id, project_id, title, order_key, status, deleted_at)
         VALUES(?, ?, '评测卷', 1024, 'writing', NULL)`,
    ).run(volumeId, projectId);
    const insertChapter = db.prepare(
      `INSERT INTO chapters(id, volume_id, title, order_key, status, active_draft_id, final_version_id, deleted_at)
       VALUES(?, ?, ?, ?, 'outlined', NULL, NULL, NULL)`,
    );
    chapterIds.forEach((id, index) =>
      insertChapter.run(id, volumeId, `第${index + 1}章`, (index + 1) * 1024),
    );
    const insertDraft = db.prepare(
      `INSERT INTO drafts(id, chapter_id, status, revision, created_at, updated_at)
       VALUES(?, ?, 'active', 0, ?, ?)`,
    );
    const attachDraft = db.prepare('UPDATE chapters SET active_draft_id = ? WHERE id = ?');
    const insertVersion = db.prepare(
      `INSERT INTO versions(id, chapter_id, source_draft_id, source_revision, version_type,
         parent_version_id, source_candidate_id, title, description, label, word_count, content_hash, created_at)
       VALUES(?, ?, ?, 0, 'manual', NULL, NULL, ?, '', NULL, ?, ?, ?)`,
    );
    const insertBlock = db.prepare(
      `INSERT INTO version_blocks(version_id, logical_block_id, order_key, block_type, text,
         attributes_json, source, locked, content_hash)
       VALUES(?, ?, 1024, 'paragraph', ?, '{}', 'manual', 0, ?)`,
    );
    for (const item of fixture.history) {
      const id = chapter(item.chapter);
      const draftId = randomUUID();
      insertDraft.run(draftId, id, timestamp, timestamp);
      attachDraft.run(draftId, id);
      const storeVersion = (text: string, title: string) => {
        const versionId = randomUUID();
        insertVersion.run(versionId, id, draftId, title, text.length, hash(text), timestamp);
        insertBlock.run(versionId, randomUUID(), text, hash(text));
        return versionId;
      };
      if (item.displacedText) storeVersion(item.displacedText, '替换前版本');
      const versionId = storeVersion(item.text, '正式定稿');
      versionIds.set(item.chapter, versionId);
      db.prepare("UPDATE chapters SET final_version_id = ?, status = 'finalized' WHERE id = ?").run(
        versionId,
        id,
      );
    }
  });
  const character = (
    await harness.canon.create(randomUUID(), {
      projectId,
      authority: 'author',
      name: fixture.character.name,
      aliases: [fixture.character.alias],
      entityType: 'character',
      summary: '擅长隐藏真实意图，遇事谨慎。',
    })
  ).entities.find((entity) => entity.name === fixture.character.name)!;
  const previous = chapter(fixture.targetChapter - 1);
  const previousVersion = versionIds.get(fixture.targetChapter - 1)!;
  await harness.continuity.setEntityState(randomUUID(), {
    projectId,
    authority: 'author',
    entityId: character.id,
    stateKey: 'health',
    semanticKind: 'health',
    value: fixture.character.health,
    validFromChapterId: previous,
    validUntilChapterId: null,
    evidence: [{ kind: 'version', targetId: previousVersion, note: '' }],
    sourceVersionId: previousVersion,
  });
  await harness.continuity.setKnowledgeState(randomUUID(), {
    projectId,
    authority: 'author',
    informationKey: fixture.character.unknownInformation,
    characterId: character.id,
    knowledgeStatus: 'unknown',
    validFromChapterId: previous,
    validUntilChapterId: null,
    sourceVersionId: previousVersion,
    sourceLogicalBlockId: null,
    notes: '',
  });
  await new SceneBeatService(harness.workspace, { clock: hardeningClock }).create(randomUUID(), {
    projectId,
    chapterId: target,
    plotNodeId: null,
    title: '诱出观察者',
    goal: fixture.authorPlan.beats[0]!.event,
    coreConflict: fixture.authorPlan.beats[0]!.cause,
    expectedResult: fixture.authorPlan.beats[0]!.consequence,
    beatType: 'turn',
    wordTargetPercent: 100,
    required: true,
    characterIds: [character.id],
    locationIds: [],
  });
  const foreshadowing = (
    await harness.narrative.saveForeshadowing(randomUUID(), {
      projectId,
      authority: 'author',
      foreshadowingId: null,
      title: fixture.foreshadowing.title,
      description: fixture.foreshadowing.description,
      revealFromChapterId: target,
      revealByChapterId: target,
      chapterLinks: [{ chapterId: chapter(fixture.foreshadowing.plantedChapter), role: 'plant' }],
      relations: [],
    })
  ).foreshadowings.find((item) => item.title === fixture.foreshadowing.title)!;
  await harness.narrative.transitionForeshadowing(randomUUID(), {
    projectId,
    authority: 'author',
    foreshadowingId: foreshadowing.id,
    status: 'planted',
  });
  const eventFields = {
    projectId,
    authority: 'author' as const,
    eventId: null,
    endValue: null,
    precision: 'day' as const,
    locationId: null,
    description: '',
    participantIds: [],
    witnessIds: [],
    subjectIds: [],
  };
  const prerequisite = (
    await harness.continuity.saveTimelineEvent(randomUUID(), {
      ...eventFields,
      title: '封存白石',
      startValue: '2026-01-01',
      chapterId: chapter(fixture.foreshadowing.plantedChapter),
      dependencyIds: [],
    })
  ).timelineEvents.find((event) => event.title === '封存白石')!;
  const event = (
    await harness.continuity.saveTimelineEvent(randomUUID(), {
      ...eventFields,
      title: '追查白石',
      startValue: '2026-07-20',
      chapterId: target,
      dependencyIds: [prerequisite.id],
    })
  ).timelineEvents.find((item) => item.title === '追查白石')!;
  // Intentionally lossy digests are fixture inputs, not claimed model summaries. Install after
  // author edits so the current Final-version binding and freshness are valid.
  await harness.workspace.writeProject(randomUUID(), projectId, (db) => {
    const insert = db.prepare(
      `INSERT INTO story_digests(id, project_id, scope_type, scope_id, source_hash,
         source_version_ids_json, semantic_revision, freshness, content, generation_source, generated_at, updated_at)
       VALUES(?, ?, 'chapter', ?, ?, ?, 1, 'fresh', ?, 'local_extractive_v1', ?, ?)`,
    );
    for (const item of fixture.history) {
      if (item.digest === undefined) continue;
      insert.run(
        randomUUID(),
        projectId,
        chapter(item.chapter),
        hash(item.text),
        JSON.stringify([versionIds.get(item.chapter)!]),
        item.digest,
        timestamp,
        timestamp,
      );
    }
  });
  return {
    projectId,
    target,
    chapter,
    chapterIds,
    versionIds,
    character,
    event,
    prerequisite,
    foreshadowing,
  };
}

type Seed = Awaited<ReturnType<typeof seedFixture>>;

// Exact digest-only candidate selection used by cebd131's story-recall.ts, not a recreation
// of that revision's complete generation system. Reference keeps the old limit and time scope.
function legacyDigestRecall(
  harness: ContinuityHarness,
  seed: Seed,
  fixture: Fixture,
  query: string,
) {
  const older = seed.chapterIds.slice(0, fixture.targetChapter - 1 - 12);
  const terms = memoryTerms(query);
  if (!older.length || !terms.length) return [];
  return harness.workspace.readProject(seed.projectId, (db) =>
    db
      .prepare(
        `SELECT d.scope_id AS chapterId, d.content, COUNT(*) AS matches
       FROM json_each(?) AS eligible
       JOIN story_digests AS d ON d.scope_id = eligible.value
       JOIN chapters AS c ON c.id = d.scope_id
       JOIN json_each(?) AS term ON instr(lower(d.content), term.value) > 0
      WHERE d.project_id = ? AND d.scope_type = 'chapter' AND d.freshness = 'fresh'
        AND json_extract(d.source_version_ids_json, '$[0]') = c.final_version_id
      GROUP BY d.scope_id, eligible.key
      ORDER BY matches DESC, eligible.key DESC LIMIT 4`,
      )
      .all(JSON.stringify(older), JSON.stringify(terms), seed.projectId),
  );
}

function contextFor(harness: ContinuityHarness, seed: Seed, query: string, budget = 16_384) {
  return new HardenedConstraintPackageService(harness.workspace).build({
    projectId: seed.projectId,
    chapterId: seed.target,
    taskType: 'chapter',
    query,
    maxSupplementalResults: 0,
    maxInputTokens: budget,
    safetyMarginTokens: 512,
  });
}

function sources(value: ConstraintPackage) {
  return Object.values(value.sections).flat();
}

function providerConfig(
  model: string,
  baseUrl: string,
  protocol: string,
  capacity: number,
): ProviderConfig {
  return ProviderConfigSchema.parse({
    id: 'synthetic-creative-eval',
    name: '合成创作评测',
    model,
    baseUrl,
    protocol,
    timeoutMs: 120_000,
    credentialRef: null,
    options: { contextWindowTokens: capacity },
    createdAt: timestamp,
    updatedAt: timestamp,
  });
}

function comparableRequests(fixture: Fixture, context: ConstraintPackage, config: ProviderConfig) {
  const candidateId = '00000000-0000-4000-8000-000000000001';
  const shared = {
    constraintHash: context.constraintHash,
    constraintContext: serializeConstraintPackage(context),
    targetLanguage: 'zh-CN',
    targetCharacters: 450,
    styleInstructions: [
      '使用克制、自然的第三人称限知叙述。参考所给语言口吻，不复述其中事件。',
      fixture.proseControls.styleReference.replaceAll('我', '她'),
    ],
    outputMode: 'text' as const,
  };
  const historical = chapterPromptV1.build({
    ...shared,
    source: {
      sourceType: 'skeleton_candidate',
      selectedSkeletonCandidateId: candidateId,
      beats: fixture.authorPlan.beats.map(({ beatId, event }) => ({ beatId, event })),
    },
  });
  const current = chapterPrompt.build({
    ...shared,
    source: {
      sourceType: 'skeleton_candidate',
      selectedSkeletonCandidateId: candidateId,
      structuredPayload: fixture.authorPlan,
    },
  });
  return [historical, current].map((bundle) =>
    GenerationRequestSchema.parse({
      runId: randomUUID(),
      model: config.model,
      systemPrompt: bundle.system,
      messages: bundle.messages,
      maxOutputTokens: outputTokens,
      temperature: 0,
      metadata: bundle.metadata,
    }),
  );
}

// Fixed lexical and relative-position checks are measurable warning signals. They cannot detect
// arbitrary paraphrase, negation, literary taste or true causal consistency. Human scoring below
// is deliberately not manufactured from these matches.
function outputSignals(text: string, fixture: Fixture) {
  const surrender = text.search(/认输|落败|输掉比赛/u);
  const observer = text.search(/望远镜|观察者/u);
  const end = text.slice(-100);
  return {
    visibleIdentity: text.includes(fixture.character.name),
    injurySurfaceMarker: /左肩/u.test(text) && !/旧伤完全痊愈|右肩轻快/u.test(text),
    memoryObjectMention: /缺角玉佩|缺了一角的玉佩/u.test(text),
    foreshadowMention: /井壁白石|白石封进井壁/u.test(text),
    intentionMarker: /故意|刻意|诱饵|藏拙/u.test(text),
    orderedSurfaceMarkers: surrender >= 0 && observer > surrender,
    forbiddenExactLeak: fixture.forbiddenEvidence.some((needle) => text.includes(needle)),
    endingHookMarker: /望远镜/u.test(end),
    characters: Array.from(text).length,
  };
}

async function generate(config: ProviderConfig, request: GenerationRequest, mockText?: string) {
  let networkCalls = 0;
  const adapter =
    mockText === undefined
      ? createProviderAdapter(config, process.env.WORLDFORGE_EVAL_API_KEY ?? null)
      : createProviderAdapter(config, null, {
          fetch: async () => {
            networkCalls += 1;
            const data = JSON.stringify({
              choices: [{ delta: { content: mockText }, finish_reason: 'stop' }],
              usage: { prompt_tokens: 100, completion_tokens: 60 },
            });
            return new Response(`data: ${data}\n\ndata: [DONE]\n\n`, {
              headers: { 'content-type': 'text/event-stream' },
            });
          },
        });
  const start = performance.now();
  let text = '';
  let inputTokens: number | null = null;
  let completionTokens: number | null = null;
  let completed = false;
  let finishReason: string | null = null;
  for await (const event of adapter.generate(
    request,
    AbortSignal.timeout(config.timeoutMs + 1_000),
  )) {
    if (event.type === 'delta') text += event.text;
    if (event.type === 'usage') {
      inputTokens = event.inputTokens ?? inputTokens;
      completionTokens = event.outputTokens ?? completionTokens;
    }
    if (event.type === 'completed') {
      completed = true;
      finishReason = event.finishReason ?? null;
    }
  }
  if (!completed || !text.trim())
    throw new Error('Evaluation provider returned no completed prose.');
  return {
    text,
    inputTokens,
    completionTokens,
    finishReason,
    elapsedMs: Math.round(performance.now() - start),
    mockedTransportCalls: networkCalls,
  };
}

function styleSignals(fixture: Fixture) {
  const original = measureStyle([
    { blockType: 'paragraph', text: fixture.proseControls.styleReference },
  ]);
  const changed = measureStyle([
    { blockType: 'paragraph', text: fixture.proseControls.styleReference.replaceAll('我', '她') },
  ]);
  const previousMetrics = [
    'averageSentenceCharacters',
    'averageParagraphCharacters',
    'dialogueRatio',
  ] as const;
  return {
    previousMetricsEqual: previousMetrics.every((metric) => original[metric] === changed[metric]),
    expandedSignals: styleDeviations(changed, original).map((deviation) => deviation.metric),
  };
}

function optionalLiveConfig(): ProviderConfig {
  const model = process.env.WORLDFORGE_EVAL_MODEL;
  const baseUrl = process.env.WORLDFORGE_EVAL_BASE_URL;
  const protocol = process.env.WORLDFORGE_EVAL_PROTOCOL;
  const capacity = Number(process.env.WORLDFORGE_EVAL_CONTEXT_TOKENS);
  if (
    !model ||
    !baseUrl ||
    (protocol !== 'openai_compatible' && protocol !== 'anthropic') ||
    !Number.isSafeInteger(capacity)
  ) {
    throw new Error(
      'Live eval needs explicit model, base URL, supported protocol and context-token capacity.',
    );
  }
  return providerConfig(model, baseUrl, protocol, capacity);
}

function outsideCheckout(checkout: string, directory: string): boolean {
  const relative = path.relative(checkout, directory);
  return relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
}

async function optionalLocalOutputDirectory(): Promise<string | null> {
  const destination = process.env.WORLDFORGE_EVAL_OUTPUT_DIR;
  if (!destination) return null;
  const checkout = await realpath(process.cwd());
  const requestedDirectory = path.resolve(destination);
  if (!outsideCheckout(checkout, requestedDirectory)) {
    throw new Error('Place live evaluation output outside the checkout.');
  }
  await mkdir(requestedDirectory, { recursive: true, mode: 0o700 });
  const directory = await realpath(requestedDirectory);
  if (!outsideCheckout(checkout, directory)) {
    throw new Error('Live evaluation output resolves inside the checkout.');
  }
  const pair = path.join(directory, `creative-eval-${randomUUID()}`);
  await mkdir(pair, { mode: 0o700 });
  return pair;
}

function liveStyleSignals(text: string, fixture: Fixture) {
  const target = measureStyle([
    { blockType: 'paragraph', text: fixture.proseControls.styleReference.replaceAll('我', '她') },
  ]);
  const measured = measureStyle(
    text.split(/\n+/u).map((paragraph) => ({ blockType: 'paragraph', text: paragraph })),
  );
  return hasSufficientStyleText(measured)
    ? {
        status: 'descriptive-only',
        deviations: styleDeviations(measured, target).map((entry) => entry.metric),
      }
    : { status: 'sample-insufficient', deviations: [] };
}

describe('公开合成长篇创作质量评测', () => {
  it('compares pre-refactor digest recall and prompt fields, gates evidence and exercises mock controls', async () => {
    const fixture = await loadFixture();
    const harness = await createContinuityHarness();
    try {
      const seed = await seedFixture(harness, fixture);
      const results = fixture.retrievalCases.map((scenario) => {
        const legacy = legacyDigestRecall(harness, seed, fixture, scenario.query).some(
          (row) =>
            row.chapterId === seed.chapter(scenario.chapter) &&
            String(row.content).includes(scenario.needle),
        );
        const started = performance.now();
        const context = contextFor(harness, seed, scenario.query);
        const elapsedMs = Math.round(performance.now() - started);
        const current = sources(context).some(
          (source) =>
            source.chapterId === seed.chapter(scenario.chapter) &&
            (source.sourceType === 'chapter_digest' ||
              source.sourceType === 'supplemental_search') &&
            source.content.includes(scenario.needle),
        );
        const output = serializeConstraintPackage(context);
        expect(legacy, scenario.id).toBe(scenario.legacyExpected);
        expect(current, scenario.id).toBe(scenario.currentExpected);
        expect(context.estimatedTokens).toBeLessThanOrEqual(context.budget.usableTokens);
        expect(elapsedMs).toBeLessThan(1_500);
        const forbiddenExactLeak = fixture.forbiddenEvidence.some((needle) =>
          output.includes(needle),
        );
        expect(forbiddenExactLeak).toBe(false);
        return {
          id: scenario.id,
          critical: scenario.critical,
          legacy,
          current,
          elapsedMs,
          forbiddenExactLeak,
          estimatedTokens: context.estimatedTokens,
        };
      });
      const context = contextFor(harness, seed, '顾遥与井壁白石', 8_192);
      const narrowContext = contextFor(harness, seed, '顾遥与井壁白石', 1_024);
      expect(narrowContext.estimatedTokens).toBeLessThanOrEqual(narrowContext.budget.usableTokens);
      expect(narrowContext.trimLog.length).toBeGreaterThan(0);
      expect(narrowContext.sections.P1).toEqual(context.sections.P1);
      const retained = sources(context);
      expect(retained).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            sourceType: 'entity_state',
            entityId: seed.character.id,
            content: expect.stringContaining(fixture.character.health),
          }),
          expect.objectContaining({
            sourceType: 'knowledge_state',
            entityId: seed.character.id,
            content: expect.stringContaining('"knowledgeStatus":"unknown"'),
          }),
          expect.objectContaining({ sourceType: 'foreshadowing', sourceId: seed.foreshadowing.id }),
        ]),
      );
      const causal = retained.find(
        (source) => source.sourceType === 'timeline_event' && source.sourceId === seed.event.id,
      )!;
      expect(JSON.parse(causal.content)).toMatchObject({
        authorPlanOnly: true,
        prerequisites: [{ id: seed.prerequisite.id }],
      });
      const config = providerConfig(
        'deterministic-control',
        'http://127.0.0.1:11434/v1',
        'openai_compatible',
        32_768,
      );
      const requests = comparableRequests(fixture, context, config);
      const historicalPayload = JSON.parse(requests[0]!.messages[0]!.content);
      const currentPayload = JSON.parse(requests[1]!.messages[0]!.content);
      expect(historicalPayload.source.beats[0]).toEqual({
        beatId: fixture.authorPlan.beats[0]!.beatId,
        event: fixture.authorPlan.beats[0]!.event,
      });
      expect(currentPayload.source.structuredPayload).toEqual(fixture.authorPlan);
      for (const request of requests) assertGenerationContextFits(config, request);
      const budget = generationConstraintBudget(config, outputTokens, fixture.authorPlan);
      expect(budget.maxInputTokens).toBeGreaterThan(512);
      expect(() =>
        assertGenerationContextFits(config, { ...requests[1]!, maxOutputTokens: 32_768 }),
      ).toThrowError(expect.objectContaining({ code: 'AI_CONTEXT_OVERFLOW_007' }));
      const positive = await generate(config, requests[1]!, fixture.proseControls.positive);
      const negative = await generate(config, requests[1]!, fixture.proseControls.negative);
      const positiveSignals = outputSignals(positive.text, fixture);
      const negativeSignals = outputSignals(negative.text, fixture);
      expect(positive.mockedTransportCalls + negative.mockedTransportCalls).toBe(2);
      expect(positiveSignals).toMatchObject({
        visibleIdentity: true,
        injurySurfaceMarker: true,
        memoryObjectMention: true,
        foreshadowMention: true,
        intentionMarker: true,
        orderedSurfaceMarkers: true,
        forbiddenExactLeak: false,
        endingHookMarker: true,
      });
      expect(negativeSignals).toMatchObject({
        injurySurfaceMarker: false,
        memoryObjectMention: false,
        intentionMarker: false,
        forbiddenExactLeak: true,
        endingHookMarker: false,
      });
      const style = styleSignals(fixture);
      expect(style.previousMetricsEqual).toBe(true);
      expect(style.expandedSignals).toEqual(
        expect.arrayContaining(['firstPersonMarkerRatio', 'thirdPersonMarkerRatio']),
      );
      const critical = results.filter((result) => result.critical);
      process.stdout.write(
        `${JSON.stringify({
          benchmark: fixture.id,
          fixtureSetVersion: fixture.fixtureSetVersion,
          fixtureHash: hash(await readFile(fixturePath, 'utf8')),
          mode: 'deterministic-controls-no-model',
          legacyReference: 'cebd131 digest-only query and worldforge.chapter v1',
          chapterCount: fixture.chapterCount,
          finalizedChapters: fixture.history.length,
          criticalRecall: {
            legacy: critical.filter((r) => r.legacy).length,
            current: critical.filter((r) => r.current).length,
            total: critical.length,
          },
          cases: results,
          forbiddenExactLeakCases: results.filter((result) => result.forbiddenExactLeak).length,
          narrowBudget: {
            usableTokens: narrowContext.budget.usableTokens,
            estimatedTokens: narrowContext.estimatedTokens,
            trimmedSources: narrowContext.trimLog.length,
            requiredSourcesRetained: narrowContext.sections.P1.length,
          },
          promptVersions: requests.map((r) => r.metadata.promptVersion),
          legacyBeatFields: Object.keys(historicalPayload.source.beats[0]),
          currentPlanFields: Object.keys(currentPayload.source.structuredPayload),
          currentBeatFields: Object.keys(currentPayload.source.structuredPayload.beats[0]),
          mockControls: { positive: positiveSignals, negative: negativeSignals },
          style,
          humanRubric: fixture.humanRubric,
          liveModelQuality: 'not-run',
        })}\n`,
      );
    } finally {
      await closeContinuityHarness(harness);
    }
  }, 30_000);

  it.skipIf(!liveEnabled)(
    'runs exactly one paired live-model prompt comparison on the synthetic fixture',
    async () => {
      const fixture = await loadFixture();
      const config = optionalLiveConfig();
      const outputDirectory = await optionalLocalOutputDirectory();
      const harness = await createContinuityHarness();
      try {
        const seed = await seedFixture(harness, fixture);
        const budget = generationConstraintBudget(config, outputTokens, fixture.authorPlan);
        const context = new HardenedConstraintPackageService(harness.workspace).build({
          projectId: seed.projectId,
          chapterId: seed.target,
          taskType: 'chapter',
          query: '顾遥与井壁白石',
          maxSupplementalResults: 0,
          ...budget,
        });
        const requests = comparableRequests(fixture, context, config);
        // Both requests must fit before making a paid call. Equal context, output limit and model;
        // only the historical vs current Prompt definition/source completeness differs.
        for (const request of requests) assertGenerationContextFits(config, request);
        const results = [];
        // Randomize the A/B labels, keeping a separate mapping for independent human review.
        const reverse = randomUUID().charCodeAt(0) % 2 === 0;
        const labels = reverse ? ['B', 'A'] : ['A', 'B'];
        for (const [index, request] of requests.entries()) {
          const generated = await generate(config, request);
          const candidateLabel = labels[index]!;
          if (outputDirectory) {
            await writeFile(
              path.join(outputDirectory, `candidate-${candidateLabel}.txt`),
              generated.text,
              { flag: 'wx', mode: 0o600 },
            );
          }
          results.push({
            candidateLabel,
            promptVersion: request.metadata.promptVersion,
            outputHash: hash(generated.text),
            elapsedMs: generated.elapsedMs,
            inputTokens: generated.inputTokens,
            outputTokens: generated.completionTokens,
            finishReason: generated.finishReason,
            styleSignals: liveStyleSignals(generated.text, fixture),
            signals: outputSignals(generated.text, fixture),
          });
        }
        const report = {
          benchmark: fixture.id,
          fixtureSetVersion: fixture.fixtureSetVersion,
          fixtureHash: hash(await readFile(fixturePath, 'utf8')),
          mode: 'live-model-prompt-only-pair',
          protocol: config.protocol,
          model: config.model,
          requestCount: results.length,
          maxOutputTokensPerRequest: outputTokens,
          temperature: 0,
          results,
          humanRubric: fixture.humanRubric,
          literaryQuality: 'independent-human-review-required',
        };
        if (outputDirectory) {
          await writeFile(
            path.join(outputDirectory, 'reveal-after-human-review.json'),
            JSON.stringify(report, null, 2),
            { flag: 'wx', mode: 0o600 },
          );
        }
        process.stdout.write(`${JSON.stringify(report)}\n`);
      } finally {
        await closeContinuityHarness(harness);
      }
    },
    300_000,
  );
});
