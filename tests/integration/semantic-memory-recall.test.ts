import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  GenerationIntentSchema,
  MemoryRecallRequestSchema,
  memoryIntentKey,
} from '@worldforge/contracts';

describe('author-initiated bounded semantic memory recall', () => {
  it('requires author confirmation and a bounded range, and binds evidence to the same writing request', () => {
    const request = {
      query: '重逢信物',
      intentKey: 'goal',
      rangeStart: 1,
      rangeEnd: 20,
      offset: 0,
      maxCharacters: 12000,
      expectedSnapshotHash: 'a'.repeat(64),
      authorApproved: true,
    };
    expect(MemoryRecallRequestSchema.safeParse({ ...request, authorApproved: false }).success).toBe(
      false,
    );
    expect(MemoryRecallRequestSchema.safeParse({ ...request, rangeEnd: 101 }).success).toBe(false);
    expect(
      GenerationIntentSchema.safeParse({
        runType: 'validate',
        memoryRecall: request,
        sourceVersionId: randomUUID(),
      }).success,
    ).toBe(false);
    const goal = {
      source: { sourceType: 'direct_chapter_goal', chapterGoal: '重逢' },
      targetLanguage: 'zh-CN',
      targetCharacters: 1500,
      styleInstructions: [],
    };
    expect(memoryIntentKey(goal)).toBe(
      memoryIntentKey({
        ...goal,
        source: { chapterGoal: '重逢', sourceType: 'direct_chapter_goal' },
      }),
    );
    expect(memoryIntentKey(goal)).not.toBe(memoryIntentKey({ ...goal, targetCharacters: 2000 }));
    const longKey = memoryIntentKey({
      ...goal,
      source: { sourceType: 'direct_chapter_goal', chapterGoal: '夜'.repeat(32768) },
      styleInstructions: Array.from({ length: 32 }, () => '风'.repeat(2000)),
    });
    expect(MemoryRecallRequestSchema.safeParse({ ...request, intentKey: longKey }).success).toBe(
      true,
    );
  });

  it('accepts an explicit historical relevance check without changing other validation targets', () => {
    expect(
      GenerationIntentSchema.safeParse({
        runType: 'validate',
        memoryRecall: {
          query: '当年用来表达守约的那件随身物件',
          intentKey: 'author-current-writing-intent',
          rangeStart: 1,
          rangeEnd: 20,
          offset: 0,
          maxCharacters: 12000,
          expectedSnapshotHash: 'a'.repeat(64),
          authorApproved: true,
        },
      }).success,
    ).toBe(true);
    expect(
      GenerationIntentSchema.safeParse({
        runType: 'validate',
        sourceVersionId: randomUUID(),
      }).success,
    ).toBe(true);
  });
});

import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import {
  prepareMemoryRecall,
  groundMemoryRecall,
  selectedMemoryEvidence,
} from '../../packages/core-service/src/semantic-memory.js';
import { memoryTerms } from '../../packages/core-service/src/story-excerpts.js';

const digest = (text: string) => createHash('sha256').update(text).digest('hex');
function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE volumes(id TEXT,project_id TEXT,title TEXT,order_key INTEGER,deleted_at TEXT);
    CREATE TABLE chapters(id TEXT,volume_id TEXT,title TEXT,order_key INTEGER,deleted_at TEXT,final_version_id TEXT);
    CREATE TABLE versions(id TEXT,chapter_id TEXT);
    CREATE TABLE version_blocks(version_id TEXT,logical_block_id TEXT,order_key INTEGER,text TEXT,content_hash TEXT);
    CREATE TABLE generation_runs(id TEXT,project_id TEXT,chapter_id TEXT,status TEXT,prompt_id TEXT);
    CREATE TABLE semantic_memory_recalls(run_id TEXT,project_id TEXT,chapter_id TEXT,receipt_json TEXT);
    CREATE TABLE generation_input_sources(run_id TEXT,source_type TEXT,source_id TEXT,metadata_json TEXT);`);
  const projectId = randomUUID();
  const volumeId = randomUUID();
  const chapterId = randomUUID();
  db.prepare('INSERT INTO volumes VALUES(?,?,?,1,NULL)').run(volumeId, projectId, '试卷');
  const examples = [
    {
      text: '少年将半枚铜铃留在她掌中，约好钟楼醒来时再见。',
      query: '随身小物承载着两人的重逢誓言',
    },
    { text: '商人收到空信封后，立刻停止了码头交易。', query: '以缄默的书面讯号终止买卖' },
    { text: '她把药瓶倒空，换入清水，守夜人随后平安醒来。', query: '暗中调包服用品避免致命伤害' },
  ];
  const ids = examples.map((item, index) => {
    const id = randomUUID(),
      versionId = randomUUID(),
      blockId = randomUUID();
    db.prepare('INSERT INTO chapters VALUES(?,?,?, ?,NULL,?)').run(
      id,
      volumeId,
      '历史' + index,
      index + 1,
      versionId,
    );
    db.prepare('INSERT INTO versions VALUES(?,?)').run(versionId, id);
    db.prepare('INSERT INTO version_blocks VALUES(?,?,1,?,?)').run(
      versionId,
      blockId,
      item.text,
      digest(item.text),
    );
    return { id, versionId, blockId };
  });
  db.prepare('INSERT INTO chapters VALUES(?,?,?,4,NULL,NULL)').run(chapterId, volumeId, '当前');
  const futureId = randomUUID(),
    futureVersion = randomUUID();
  db.prepare('INSERT INTO chapters VALUES(?,?,?,5,NULL,?)').run(
    futureId,
    volumeId,
    '后文',
    futureVersion,
  );
  db.prepare('INSERT INTO versions VALUES(?,?)').run(futureVersion, futureId);
  db.prepare('INSERT INTO version_blocks VALUES(?,?,1,?,?)').run(
    futureVersion,
    randomUUID(),
    '未来揭晓的真正名字',
    digest('未来揭晓的真正名字'),
  );
  return { db, projectId, chapterId, examples, ids };
}

describe('bounded semantic candidates and evidence authority (injected selector, not live-model quality)', () => {
  it('ranks author-defined equivalent names offline outside the first window and drops superseded finals', () => {
    const f = fixture();
    try {
      f.db.exec(
        "CREATE TABLE project_dictionary(term TEXT, normalized_term TEXT, replacement_term TEXT,action TEXT); INSERT INTO project_dictionary VALUES('信物','信物','铜铃','alias'),('凭证','凭证','铜铃','alias')",
      );
      f.db
        .exec(`CREATE TABLE entities(id TEXT, project_id TEXT,name TEXT, aliases_json TEXT,status TEXT);
        CREATE TABLE character_relationships(project_id TEXT,from_character_id TEXT,to_character_id TEXT,valid_from_chapter_id TEXT,source_version_id TEXT,record_status TEXT,valid_until_chapter_id TEXT);`);
      const entity = f.db.prepare("INSERT INTO entities VALUES(?,?,?,?,'active')");
      entity.run('a', f.projectId, '少年', '["阿远","来客"]');
      entity.run('b', f.projectId, '商人', '["来客"]');
      f.db
        .prepare("INSERT INTO character_relationships VALUES(?,?,?,?,?,'current',NULL)")
        .run(f.projectId, 'a', 'b', f.ids[0]!.id, f.ids[0]!.versionId);
      const lookup = (query: string) =>
        prepareMemoryRecall(
          f.db,
          f.projectId,
          f.chapterId,
          {
            query,
            intentKey: 'local',
            rangeStart: 1,
            rangeEnd: 10,
            offset: 0,
            maxCharacters: 2000,
          },
          true,
        );
      f.db
        .prepare('UPDATE version_blocks SET text=? WHERE text=?')
        .run('无'.repeat(4000) + f.examples[0]!.text, f.examples[0]!.text);
      expect(lookup('阿远').passages.map((p) => p.text)).toEqual(
        f.examples.slice(0, 2).map((e) => e.text),
      );
      const until = f.db.prepare('UPDATE character_relationships SET valid_until_chapter_id=?');
      until.run(f.chapterId);
      expect(lookup('阿远').passages.map((p) => p.chapterId)).toEqual([f.ids[0]!.id]);
      until.run(f.ids[2]!.id);
      expect(lookup('阿远').passages.map((p) => p.chapterId)).toEqual([f.ids[0]!.id]);
      f.db.exec(
        'UPDATE character_relationships SET valid_until_chapter_id=(SELECT id FROM chapters WHERE order_key=5)',
      );
      expect(lookup('阿远').passages.map((p) => p.chapterId)).toEqual([f.ids[0]!.id, f.ids[1]!.id]);
      until.run(null);
      expect(lookup('来客').passages).toHaveLength(0);
      expect(lookup('凭证').passages[0]?.text).toBe(f.examples[0]!.text);
      expect(lookup('未来揭晓').passages).toHaveLength(0);
      const insert = f.db.prepare('INSERT INTO version_blocks VALUES(?,?,?,?,?)');
      for (let index = 0; index < 10; index++) {
        const value = '远山钟声' + index;
        insert.run(
          f.ids[index === 9 ? 1 : 0]!.versionId,
          randomUUID(),
          index + 2,
          value,
          digest(value),
        );
      }
      const hits = lookup('远山钟声').passages;
      expect(hits).toHaveLength(8);
      expect(hits.slice(0, 2).map((p) => p.chapterId)).toEqual(f.ids.slice(0, 2).map((v) => v.id));
      expect(new Set(hits.map((p) => p.id)).size).toBe(8);
      f.db.exec('UPDATE chapters SET final_version_id=NULL WHERE order_key=1');
      expect(lookup('阿远').passages).toHaveLength(0);
      expect(lookup('信物').passages).toHaveLength(0);
    } finally {
      f.db.close();
    }
  });
  it('admits independent no-overlap examples to the same nonlexical historical range and preserves negative abstention', () => {
    const f = fixture();
    try {
      for (const sample of f.examples) {
        expect(memoryTerms(sample.query).some((term) => sample.text.includes(term))).toBe(false);
        const preview = prepareMemoryRecall(f.db, f.projectId, f.chapterId, {
          query: sample.query,
          intentKey: 'goal-A',
          rangeStart: 1,
          rangeEnd: 3,
          offset: 0,
          maxCharacters: 2000,
        });
        expect(preview.passages).toHaveLength(3);
        const selected = preview.passages.find((p) => p.text === sample.text)!;
        const evidence = groundMemoryRecall(preview, {
          matches: [{ passageId: selected.id, quote: sample.text }],
        });
        expect(evidence[0]?.quote).toBe(sample.text);
        expect(preview.sentCharacters).toBe(f.examples.reduce((n, s) => n + s.text.length, 0));
        expect(JSON.stringify(preview)).not.toContain('未来揭晓');
      }
      const preview = prepareMemoryRecall(f.db, f.projectId, f.chapterId, {
        query: '无人星球上的机械探测器',
        intentKey: 'goal-A',
        rangeStart: 1,
        rangeEnd: 3,
        offset: 0,
        maxCharacters: 2000,
      });
      expect(groundMemoryRecall(preview, { matches: [] })).toEqual([]);
      expect(() =>
        groundMemoryRecall(preview, {
          matches: [{ passageId: '0'.repeat(64), quote: '给定范围之外的原文' }],
        }),
      ).toThrow();
      expect(() =>
        groundMemoryRecall(preview, {
          matches: [{ passageId: preview.passages[0]!.id, quote: '模型自行编出来的一句话' }],
        }),
      ).toThrow();
      expect(() =>
        groundMemoryRecall(preview, {
          matches: [
            { passageId: preview.passages[0]!.id, quote: preview.passages[0]!.text },
            { passageId: preview.passages[0]!.id, quote: preview.passages[0]!.text },
          ],
        }),
      ).toThrow();
    } finally {
      f.db.close();
    }
  });
  it('does not split a surrogate pair or loop on malformed trailing text', () => {
    const f = fixture();
    try {
      const body = 'A'.repeat(799) + '🌱' + 'B' + '\uD800';
      f.db
        .prepare('UPDATE version_blocks SET text=?,content_hash=? WHERE version_id=?')
        .run(body, digest(body), f.ids[0]!.versionId);
      const result = prepareMemoryRecall(f.db, f.projectId, f.chapterId, {
        query: '字符边界',
        intentKey: 'goal-A',
        rangeStart: 1,
        rangeEnd: 1,
        offset: 0,
        maxCharacters: 2000,
      });
      expect(result.passages).toHaveLength(2);
      // SQLite may replace an unpaired UTF-16 surrogate with U+FFFD; either representation must terminate.
      expect(result.passages.map((p) => p.text).join('')).toContain('🌱B');
      expect(result.passages[0]!.text).not.toContain('�');
    } finally {
      f.db.close();
    }
  });
  it('paginates all original windows, exposes omitted candidates and detects changed text', () => {
    const f = fixture();
    try {
      const body = '春风吹过空旷站台。'.repeat(400);
      f.db
        .prepare('UPDATE version_blocks SET text=?,content_hash=? WHERE version_id=?')
        .run(body, digest(body), f.ids[0]!.versionId);
      const scope = {
        query: '表达约定的信物',
        intentKey: 'goal-A',
        rangeStart: 1,
        rangeEnd: 3,
        offset: 0,
        maxCharacters: 2000,
      };
      const first = prepareMemoryRecall(f.db, f.projectId, f.chapterId, scope);
      expect(first.sentCharacters).toBeLessThanOrEqual(2000);
      expect(first.nextOffset).not.toBeNull();
      const second = prepareMemoryRecall(f.db, f.projectId, f.chapterId, {
        ...scope,
        offset: first.nextOffset!,
      });
      expect(first.passages.some((p) => second.passages.some((s) => p.id === s.id))).toBe(false);
      f.db
        .prepare('UPDATE version_blocks SET text=? WHERE version_id=?')
        .run('改写过的原文', f.ids[0]!.versionId);
      expect(prepareMemoryRecall(f.db, f.projectId, f.chapterId, scope).snapshotHash).not.toBe(
        first.snapshotHash,
      );
    } finally {
      f.db.close();
    }
  });
  it('re-reads original authority and rejects another goal, invalid selection, replacement final and time reordering', () => {
    const f = fixture();
    try {
      const preview = prepareMemoryRecall(f.db, f.projectId, f.chapterId, {
        query: f.examples[0]!.query,
        intentKey: 'goal-A',
        rangeStart: 1,
        rangeEnd: 3,
        offset: 0,
        maxCharacters: 2000,
      });
      const runId = randomUUID();
      const evidence = groundMemoryRecall(preview, {
        matches: [{ passageId: preview.passages[0]!.id, quote: f.examples[0]!.text }],
      });
      f.db
        .prepare("INSERT INTO generation_runs VALUES(?,?,?,'succeeded','worldforge.memory-recall')")
        .run(runId, f.projectId, f.chapterId);
      f.db.prepare('INSERT INTO semantic_memory_recalls VALUES(?,?,?,?)').run(
        runId,
        f.projectId,
        f.chapterId,
        JSON.stringify({
          runId,
          status: 'current',
          query: preview.scope.query,
          intentKey: 'goal-A',
          snapshotHash: preview.snapshotHash,
          evidence,
        }),
      );
      f.db
        .prepare("INSERT INTO generation_input_sources VALUES(?,'scope',?,?)")
        .run(runId, f.chapterId, JSON.stringify({ scope: preview.scope }));
      const selection = { runId, evidenceIds: [evidence[0]!.id] };
      expect(
        selectedMemoryEvidence(f.db, f.projectId, f.chapterId, 'goal-A', selection)[0]?.excerpt,
      ).toBe(f.examples[0]!.text);
      expect(() =>
        selectedMemoryEvidence(f.db, f.projectId, f.chapterId, 'goal-B', selection),
      ).toThrow();
      expect(() =>
        selectedMemoryEvidence(f.db, f.projectId, f.chapterId, 'goal-A', {
          runId,
          evidenceIds: ['0'.repeat(64)],
        }),
      ).toThrow();
      f.db.prepare('UPDATE chapters SET order_key=8 WHERE id=?').run(f.ids[0]!.id);
      expect(() =>
        selectedMemoryEvidence(f.db, f.projectId, f.chapterId, 'goal-A', selection),
      ).toThrow();
      f.db
        .prepare('UPDATE chapters SET order_key=1,final_version_id=? WHERE id=?')
        .run(randomUUID(), f.ids[0]!.id);
      expect(() =>
        selectedMemoryEvidence(f.db, f.projectId, f.chapterId, 'goal-A', selection),
      ).toThrow();
    } finally {
      f.db.close();
    }
  });
});
