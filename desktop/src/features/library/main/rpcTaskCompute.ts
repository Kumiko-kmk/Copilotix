import type { DocumentOperations } from '@features/document/contract/rpc'
import type { CopilotixTask } from '../contract/documentTypes'
import type { CoreRequester } from '@platform/rpc/contract/protocol'
import type { ParsingOperations } from '@features/parsing/contract/rpc'
import type { TranslationOperations } from '@features/translation/contract/rpc'
import type { LibraryOperations } from '../contract/rpc'

/** Compute operations behind TaskComputePort: import (library), parser output (parsing) and translation plans. */
type ComputeOperations = LibraryOperations & ParsingOperations & TranslationOperations & DocumentOperations
import type { NormalizeParserOutputResult, TaskComputePort } from '../contract/taskCompute'
import type {
  TranslationPlanFinalizeResult,
  TranslationPlanListResult,
  TranslationPlanMutationResult,
  TranslationPlanOpenResult
} from '@features/translation/contract/translationPlanProtocol'
import type { TranslationProviderId } from '@features/document/contract/translation'

/**
 * Compute operations share one FIFO lane in the Utility, and a long paper can
 * keep it busy for minutes. They are cancelled through the job signal, so the
 * default 30 s RPC timeout would only turn queueing into spurious failures.
 */
export const COMPUTE_RPC_TIMEOUT_MS = 10 * 60_000

/** Main-side compute proxy; all heavy file/hash/mapping work remains utility-owned. */
export class RpcTaskCompute implements TaskComputePort {
  constructor(private readonly supervisor: CoreRequester<ComputeOperations>) {}

  async ensureDocumentModel(documentId: string) {
    return this.supervisor.request('compute:document-model', { documentId }, { timeoutMs: COMPUTE_RPC_TIMEOUT_MS })
  }

  async hashFile(path: string): Promise<string> {
    const result = await this.supervisor.request('compute:hash-file', { path }, { timeoutMs: COMPUTE_RPC_TIMEOUT_MS })
    return result.sha256
  }

  async importPdf(sourcePath: string, documentId: string, options: { skipFirstPage?: boolean } = {}): Promise<{ sha256: string; size: number }> {
    return this.supervisor.request('compute:import-pdf', {
      sourcePath,
      documentId,
      ...(options.skipFirstPage ? { skipFirstPage: true } : {})
    }, { timeoutMs: COMPUTE_RPC_TIMEOUT_MS })
  }

  async parserRangeCount(taskId: string, signal: AbortSignal): Promise<number> {
    const result = await this.supervisor.request('compute:parser-range-count', { taskId }, { signal, timeoutMs: COMPUTE_RPC_TIMEOUT_MS })
    return result.pageCount
  }

  async assembleParserRanges(taskId: string, jobId: string, pageCount: number, signal: AbortSignal): Promise<boolean> {
    const result = await this.supervisor.request('compute:assemble-parser-ranges', { taskId, jobId, pageCount }, { signal, timeoutMs: COMPUTE_RPC_TIMEOUT_MS })
    return result.verified
  }

  async normalizeParserOutput(task: CopilotixTask, extractedDir: string, jobId?: string): Promise<NormalizeParserOutputResult> {
    return this.supervisor.request('compute:normalize-parser', {
      task,
      extractedDir,
      ...(jobId === undefined ? {} : { jobId })
    }, { timeoutMs: COMPUTE_RPC_TIMEOUT_MS })
  }

  async rebuildMappings(taskId: string, outputDir: string): Promise<void> {
    await this.supervisor.request('compute:rebuild-mappings', { taskId, outputDir }, { timeoutMs: COMPUTE_RPC_TIMEOUT_MS })
  }

  async repairTextLayer(taskId: string): Promise<{ repaired: number; unresolved: number }> {
    return this.supervisor.request('compute:repair-text-layer', { taskId }, { timeoutMs: COMPUTE_RPC_TIMEOUT_MS })
  }

  async openTranslationPlan(taskId: string, jobId: string, signal?: AbortSignal): Promise<TranslationPlanOpenResult> {
    return this.supervisor.request('compute:translation-plan-open', { taskId, jobId }, { signal, timeoutMs: COMPUTE_RPC_TIMEOUT_MS })
  }

  async listTranslationWork(taskId: string, jobId: string, cursor?: number, limit?: number, signal?: AbortSignal): Promise<TranslationPlanListResult> {
    return this.supervisor.request('compute:translation-plan-list', {
      taskId,
      jobId,
      ...(cursor === undefined ? {} : { cursor }),
      ...(limit === undefined ? {} : { limit })
    }, { signal, timeoutMs: COMPUTE_RPC_TIMEOUT_MS })
  }

  async tryTranslationCache(
    taskId: string,
    jobId: string,
    unitId: string,
    provider: TranslationProviderId,
    model: string,
    signal?: AbortSignal
  ): Promise<TranslationPlanMutationResult> {
    return this.supervisor.request('compute:translation-plan-cache', { taskId, jobId, unitId, provider, model }, { signal, timeoutMs: COMPUTE_RPC_TIMEOUT_MS })
  }

  async applyTranslation(
    taskId: string,
    jobId: string,
    unitId: string,
    responsePath?: string,
    provider?: TranslationProviderId | null,
    model?: string | null,
    signal?: AbortSignal
  ): Promise<TranslationPlanMutationResult> {
    return this.supervisor.request('compute:translation-plan-apply', {
      taskId,
      jobId,
      unitId,
      ...(responsePath === undefined ? {} : { responsePath }),
      ...(provider === undefined ? {} : { provider }),
      ...(model === undefined ? {} : { model })
    }, { signal, timeoutMs: COMPUTE_RPC_TIMEOUT_MS })
  }

  async failTranslation(taskId: string, jobId: string, unitId: string, error?: string, signal?: AbortSignal): Promise<TranslationPlanMutationResult> {
    return this.supervisor.request('compute:translation-plan-fail', {
      taskId,
      jobId,
      unitId,
      ...(error === undefined ? {} : { error })
    }, { signal, timeoutMs: COMPUTE_RPC_TIMEOUT_MS })
  }

  async finalizeTranslation(taskId: string, jobId: string, signal?: AbortSignal): Promise<TranslationPlanFinalizeResult> {
    return this.supervisor.request('compute:translation-plan-finalize', { taskId, jobId }, { signal, timeoutMs: COMPUTE_RPC_TIMEOUT_MS })
  }
}
