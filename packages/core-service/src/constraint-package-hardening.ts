import {
  ConstraintPackageBuildInputSchema,
  SearchProjectInputSchema,
  SearchProjectResultSchema,
  type ConstraintPackage,
  type ConstraintPackageBuildInput,
  type SearchProjectInput,
  type SearchProjectResult,
  type SearchResultItem,
} from '@worldforge/contracts';

import {
  applyConstraintAuthorityPolicy,
  type ConstraintInput,
} from './constraint-package-authority.js';
import {
  ConstraintPackageService as BaseConstraintPackageService,
  type ConstraintPackageServiceOptions,
} from './constraint-package.js';
import type { ProjectWorkspaceService } from './project-workspace.js';
import { HardenedSearchIndexService } from './search-index-hardening.js';
import { isCurrentSupplementalEvidence } from './story-recall.js';

interface SupplementalContext {
  readonly projectId: string;
  readonly currentChapterId: string;
  readonly eligibleChapterIds: ReadonlySet<string>;
  readonly finalVersionIds: ReadonlyMap<string, string>;
}

function deduplicate(items: readonly SearchResultItem[], limit: number): SearchResultItem[] {
  const seen = new Set<string>();
  const result: SearchResultItem[] = [];
  for (const item of items) {
    const key = `${item.sourceType}:${item.targetId}:${item.anchorId ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(item);
    if (result.length >= limit) break;
  }
  return result;
}

class ConstraintAwareSearchIndexService extends HardenedSearchIndexService {
  #context: SupplementalContext | null = null;

  runWithContext<T>(context: SupplementalContext, operation: () => T): T {
    if (this.#context) throw new Error('CONSTRAINT_SEARCH_CONTEXT_REENTRANT');
    this.#context = context;
    try {
      return operation();
    } finally {
      this.#context = null;
    }
  }

  override search(raw: SearchProjectInput): SearchProjectResult {
    const input = SearchProjectInputSchema.parse(raw);
    const context = this.#context;
    if (!context || context.projectId !== input.projectId) return super.search(input);

    const expandedLimit = Math.min(100, Math.max(input.limit * 8, input.limit + 32));
    const result = super.search({ ...input, limit: expandedLimit });
    const items = deduplicate(
      result.items.filter(
        (item) =>
          (item.chapterId === null || context.eligibleChapterIds.has(item.chapterId)) &&
          !(item.sourceType === 'draft' && item.chapterId === context.currentChapterId) &&
          isCurrentSupplementalEvidence(item, context.finalVersionIds),
      ),
      input.limit,
    );
    return SearchProjectResultSchema.parse({ ...result, items });
  }
}

/**
 * Constraint package runtime that applies the authoritative chapter-time policy after the base
 * package is assembled. Supplemental recall is filtered before its caller limit, while the final
 * package removes Final-only current drafts, projects future narrative state, and restores archived
 * entities only when the target chapter still references them through SceneBeat authority.
 */
export class HardenedConstraintPackageService extends BaseConstraintPackageService {
  readonly #workspace: ProjectWorkspaceService;
  readonly #contextualSearch: ConstraintAwareSearchIndexService | null;

  constructor(workspace: ProjectWorkspaceService, options: ConstraintPackageServiceOptions = {}) {
    const contextualSearch = options.searchIndex
      ? null
      : new ConstraintAwareSearchIndexService(workspace);
    super(workspace, {
      ...options,
      ...(contextualSearch ? { searchIndex: contextualSearch } : {}),
    });
    this.#workspace = workspace;
    this.#contextualSearch = contextualSearch;
  }

  override build(raw: ConstraintPackageBuildInput): ConstraintPackage {
    const input = ConstraintPackageBuildInputSchema.parse(raw);
    if (!this.#contextualSearch) {
      return super.build(input);
    }

    const chapters = this.#workspace.readProject(input.projectId, (connection) =>
      connection
        .prepare(
          `SELECT chapter.id, chapter.final_version_id AS finalVersionId
             FROM chapters chapter
             JOIN volumes volume ON volume.id = chapter.volume_id
            WHERE volume.project_id = ? AND chapter.deleted_at IS NULL
              AND volume.deleted_at IS NULL
            ORDER BY volume.order_key, chapter.order_key, chapter.id`,
        )
        .all(input.projectId),
    );
    const chapterIndex = chapters.findIndex((row) => row.id === input.chapterId);
    if (chapterIndex < 0) {
      return super.build(input);
    }

    return this.#contextualSearch.runWithContext(
      {
        projectId: input.projectId,
        currentChapterId: input.chapterId,
        eligibleChapterIds: new Set(
          chapters.slice(0, chapterIndex + 1).map((row) => String(row.id)),
        ),
        finalVersionIds: new Map(
          chapters
            .slice(0, chapterIndex + 1)
            .flatMap((row) =>
              typeof row.finalVersionId === 'string'
                ? [[String(row.id), row.finalVersionId] as const]
                : [],
            ),
        ),
      },
      () => super.build(input),
    );
  }

  protected override finalize(
    input: ConstraintPackageBuildInput,
    value: ConstraintInput,
  ): ConstraintPackage {
    return applyConstraintAuthorityPolicy(this.#workspace, input, value);
  }
}
