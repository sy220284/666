import type { DatabaseSync } from 'node:sqlite';

import type { VersionBlockRow, VersionRow } from './validation-model.js';
import { authorityConflictRules } from './authority-conflict-rules.js';
import type { RuleIssue } from './validation-rule-model.js';
import { sqliteResult } from '../database/sqlite-result.js';

export const RULE_VERSION = 'worldforge.rules.v3';
export const CONFIG_VERSION = 'document-structure.v2';
export const RULE_CONFIG = {
  repeatedPunctuationMinimum: 3,
} as const;

export function rules(
  database: DatabaseSync,
  version: VersionRow,
  blocks: readonly VersionBlockRow[],
): RuleIssue[] {
  const issues: RuleIssue[] = [];
  const bodyBlocks = blocks.filter((block) => block.blockType !== 'separator');
  for (const block of bodyBlocks) {
    if (!block.text.trim()) {
      issues.push({
        issueType: 'format.empty_block',
        severity: 'medium',
        rationale: '正文中存在空内容块，可能影响导出和阅读连续性。',
        suggestion: '建议删除空块或补充正文。',
        logicalBlockId: block.logicalBlockId,
        expectedBlockHash: block.contentHash,
        textQuote: null,
        rangeHint: null,
        evidenceIds: [block.logicalBlockId],
        ruleId: 'format.empty_block',
      });
    }
    const repeated = /([!?！？。，,.])\1{2,}/u.exec(block.text);
    if (repeated?.index !== undefined) {
      issues.push({
        issueType: 'format.repeated_punctuation',
        severity: 'low',
        rationale: '检测到连续重复标点，可能是输入错误。',
        suggestion: '建议核对标点是否符合作者意图。',
        logicalBlockId: block.logicalBlockId,
        expectedBlockHash: block.contentHash,
        textQuote: repeated[0],
        rangeHint: { start: repeated.index, end: repeated.index + repeated[0].length },
        evidenceIds: [block.logicalBlockId],
        ruleId: 'format.repeated_punctuation',
      });
    }
  }
  const missingRequired = sqliteResult<
    Array<{
      readonly id: string;
      readonly title: string;
    }>
  >(
    database
      .prepare(
        `SELECT beat.id, beat.title
         FROM scene_beats beat
        WHERE beat.project_id = ? AND beat.chapter_id = ?
          AND beat.is_required = 1 AND beat.deleted_at IS NULL
          AND NOT EXISTS (
            SELECT 1
              FROM scene_beat_block_links link
              JOIN draft_blocks draft_block ON draft_block.id = link.draft_block_id
              JOIN version_blocks version_block
                ON version_block.logical_block_id = draft_block.logical_block_id
               AND version_block.version_id = ?
             WHERE link.scene_beat_id = beat.id
          )
        ORDER BY beat.order_key, beat.id`,
      )
      .all(version.projectId, version.chapterId, version.versionId),
  );
  for (const beat of missingRequired) {
    issues.push({
      issueType: 'structure.required_scene_beat',
      severity: 'high',
      rationale: `必选 SceneBeat“${beat.title}”没有对应的定稿正文块。`,
      suggestion: '建议核对章节结构或正文块与 SceneBeat 的关联。',
      logicalBlockId: null,
      expectedBlockHash: null,
      textQuote: null,
      rangeHint: null,
      evidenceIds: [beat.id, version.versionId],
      ruleId: 'structure.required_scene_beat',
    });
  }
  return [...issues, ...authorityConflictRules(database, version)];
}
