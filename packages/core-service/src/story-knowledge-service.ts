import {
  StoryKnowledgeProjectionInputSchema,
  StoryKnowledgeProjectionSchema,
  type StoryKnowledgeProjection,
  type StoryKnowledgeProjectionInput,
} from '@worldforge/contracts';

import { CandidateService } from './candidate.js';
import { GenerationSourceResolver } from './generation-source-resolver.js';
import { HardenedConstraintPackageService } from './constraint-package-hardening.js';
import {
  formatResearchReferenceMessage,
  snapshotResearchReferences,
} from './generation/research-reference-context.js';
import { buildChapterContext } from './chapter-context.js';
import type { ProjectWorkspaceService } from './project-workspace.js';
import {
  projectChapterAssist,
  projectForeshadowingLane,
} from './story-knowledge-chapter-assist.js';
import { projectHistory } from './story-knowledge-history.js';
import {
  StoryKnowledgeProjectionService as BaseStoryKnowledgeProjectionService,
  StoryKnowledgeProjectionServiceError,
} from './story-knowledge-projection.js';

export { StoryKnowledgeProjectionServiceError };

export class StoryKnowledgeProjectionService {
  readonly #base: BaseStoryKnowledgeProjectionService;

  constructor(private readonly workspace: ProjectWorkspaceService) {
    this.#base = new BaseStoryKnowledgeProjectionService(workspace);
  }

  project(rawInput: StoryKnowledgeProjectionInput): StoryKnowledgeProjection {
    const input = StoryKnowledgeProjectionInputSchema.parse(rawInput);
    if (
      input.view !== 'foreshadowing' &&
      input.view !== 'history' &&
      input.view !== 'chapter_assist'
    ) {
      return this.#base.project(input);
    }
    const preview = input.view === 'chapter_assist' ? input.preview : undefined;
    const intent = preview?.intent;
    const context = () => {
      if (intent?.runType !== 'chapter') return undefined;
      const resolved = new GenerationSourceResolver(
        this.workspace,
        new CandidateService(this.workspace),
      ).resolveChapter(input.projectId, input.chapterId, intent.source);
      const constraints = buildChapterContext(
        new HardenedConstraintPackageService(this.workspace),
        input.projectId,
        input.chapterId,
        intent,
        resolved,
        preview?.capacity,
      );
      return { constraints, source: JSON.stringify(resolved.source, null, 2) };
    };
    const prepared = context();
    return this.workspace.readProject(input.projectId, (connection) => {
      const chapter = connection
        .prepare(
          `SELECT 1 AS found
             FROM chapters chapter
             JOIN volumes volume ON volume.id = chapter.volume_id
            WHERE chapter.id = ? AND volume.project_id = ?
              AND chapter.deleted_at IS NULL AND volume.deleted_at IS NULL`,
        )
        .get(input.chapterId, input.projectId);
      if (!chapter) {
        throw new StoryKnowledgeProjectionServiceError(
          'STORY_KNOWLEDGE_NOT_FOUND',
          'The requested Story Knowledge chapter was not found.',
        );
      }
      const projection =
        input.view === 'chapter_assist'
          ? projectChapterAssist(connection, input)
          : input.view === 'history'
            ? projectHistory(connection, input)
            : projectForeshadowingLane(connection, input);
      if (prepared) {
        const chapters = connection
          .prepare(
            `SELECT c.id, v.title || ' / ' || c.title AS label, c.final_version_id AS finalVersionId FROM chapters c JOIN volumes v ON c.volume_id=v.id WHERE v.project_id=? AND v.deleted_at IS NULL AND c.deleted_at IS NULL ORDER BY v.order_key,c.order_key,c.id`,
          )
          .all(input.projectId);
        const references = preview?.researchReferences ?? [];
        const researchMessage = formatResearchReferenceMessage(
          snapshotResearchReferences(connection, input.projectId, references),
        );
        return StoryKnowledgeProjectionSchema.parse({
          ...projection,
          context: { ...prepared, chapters, ...(researchMessage ? { researchMessage } : {}) },
        });
      }
      return StoryKnowledgeProjectionSchema.parse(projection);
    });
  }
}
