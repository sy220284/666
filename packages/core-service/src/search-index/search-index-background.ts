import { randomUUID } from 'node:crypto';

import type { ProjectWorkspaceSummary } from '@worldforge/contracts';

import { runWithCommandIdentity } from '../command-identity-context.js';
import type { ProjectSearchIndexMaintenance } from '../project-workspace.js';
import type { SearchIndexService } from './search-index-service.js';

const BATCH_SIZE = 8;

/** A bounded single-flight consumer, owned by the active utility workspace.
 * The durable queue remains the authority; this class owns no indexed content.
 */
export class SearchIndexBackground implements ProjectSearchIndexMaintenance {
  readonly #search: SearchIndexService;
  #projectId: string | null = null;
  #scheduled: NodeJS.Immediate | null = null;
  #running: Promise<void> | null = null;
  #runningRequestId: string | null = null;
  #requested = false;

  constructor(search: SearchIndexService) {
    this.#search = search;
  }

  resume(project: ProjectWorkspaceSummary | null): void {
    this.#projectId = project?.databaseMode === 'read-write' ? project.projectId : null;
    if (this.#projectId) this.#request();
  }

  committed(requestId: string, projectId: string): void {
    if (this.#projectId !== projectId || requestId === this.#runningRequestId) return;
    this.#request();
  }

  async pause(): Promise<void> {
    this.#projectId = null;
    this.#requested = false;
    if (this.#scheduled) clearImmediate(this.#scheduled);
    this.#scheduled = null;
    await this.#running;
  }

  #request(): void {
    if (!this.#projectId) return;
    this.#requested = true;
    if (this.#scheduled || this.#running) return;
    // Each batch yields to the utility event loop before acquiring the writer.
    this.#scheduled = setImmediate(() => {
      this.#scheduled = null;
      const projectId = this.#projectId;
      if (!projectId) return;
      this.#requested = false;
      this.#running = this.#process(projectId).finally(() => {
        this.#running = null;
        if (this.#requested) this.#request();
      });
    });
  }

  async #process(projectId: string): Promise<void> {
    try {
      const state = this.#search.getState(projectId);
      if (state.status === 'ready' || state.pendingCount + state.failedCount === 0) return;
      const requestId = randomUUID();
      this.#runningRequestId = requestId;
      const input = { projectId, limit: BATCH_SIZE };
      const result = await runWithCommandIdentity('search-index.background', input, () =>
        this.#search.processPending(requestId, input),
      );
      // Retry failed targets upon a future real mutation/open, not in a busy loop.
      // Successful progress, including partial progress, may continue next tick.
      if (this.#projectId === projectId && result.remaining > 0 && result.succeeded > 0)
        this.#requested = true;
    } catch {
      // Preserve the authoritative fallback and the durable queue. Report the
      // failure without putting private draft data or paths in process logs.
      process.stderr.write('[worldforge-core] search-index.background.failed\n');
    } finally {
      this.#runningRequestId = null;
    }
  }
}
