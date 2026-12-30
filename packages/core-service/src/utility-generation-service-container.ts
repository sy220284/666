import { ModelEvaluationService } from './model-evaluation-service.js';
import { CandidateService } from './candidate.js';
import { HardenedConstraintPackageService } from './constraint-package-hardening.js';
import { GenerationRunService } from './generation-run.js';
import { GenerationRuntime, type GenerationTaskProtocol } from './generation-runtime.js';
import { GenerationSourceResolver } from './generation-source-resolver.js';
import { LongformAiService } from './longform-ai-service.js';
import { JournalService } from './journal-service.js';
import type { ProjectWorkspaceService } from './project-workspace.js';
import { StateProposalService } from './state-proposal.js';
import type { UtilityGenerationServices } from './utility-generation-router.js';
import { ValidationService } from './validation.js';

export function createUtilityGenerationServiceContainer(
  projectWorkspace: ProjectWorkspaceService,
  taskProtocol: GenerationTaskProtocol,
) {
  const generationRuns = new GenerationRunService(projectWorkspace);
  const generationRuntime = new GenerationRuntime(generationRuns, taskProtocol);
  const candidates = new CandidateService(projectWorkspace);
  const stateProposals = new StateProposalService(projectWorkspace);
  const validation = new ValidationService(projectWorkspace);
  const journal = new JournalService(projectWorkspace);
  const generationServices: UtilityGenerationServices = {
    modelEvaluation: new ModelEvaluationService(projectWorkspace, generationRuns, taskProtocol),
    constraints: new HardenedConstraintPackageService(projectWorkspace),
    longform: new LongformAiService(projectWorkspace),
    runs: generationRuns,
    runtime: generationRuntime,
    sources: new GenerationSourceResolver(projectWorkspace, candidates),
    stateProposals,
    validation,
    journal,
  };

  return {
    generationRuns,
    generationRuntime,
    candidates,
    stateProposals,
    validation,
    journal,
    generationServices,
  };
}

export type UtilityGenerationServiceContainer = ReturnType<
  typeof createUtilityGenerationServiceContainer
>;
