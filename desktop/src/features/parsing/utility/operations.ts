import type { CoreUtilityOperationHandler } from '@platform/rpc/utility/coreUtilityRuntime'
import type { CopilotixTask } from '@features/library/contract/documentTypes'
import type { V2TaskRepositoryCompat } from '@features/library/utility'
import { assembleRanges, countRangePages } from './rangeAssembly'
import { coreRepairTextLayerPayloadSchema, rangeAssemblyPayload, rangeCountPayload, type ParsingOperations } from '../contract/rpc'
import { normalizeParserOutput, rebuildMappings, repairParsedTextLayer } from './parserOutput'

/** Utility handlers of parsing; `repository` throws while the database is not ready. */
export function createParsingOperations(repository: () => V2TaskRepositoryCompat) {
  const handlers: Record<keyof ParsingOperations, CoreUtilityOperationHandler> = {
    'compute:parser-range-count': async (request, signal) => {
      const { taskId } = rangeCountPayload.parse(request.payload)
      const task = repository().getTask(taskId)
      return { pageCount: task ? await countRangePages(task.outputDir, signal) : 0 }
    },
    'compute:assemble-parser-ranges': async (request, signal) => {
      const { taskId, jobId, pageCount } = rangeAssemblyPayload.parse(request.payload)
      const task = repository().getTask(taskId)
      return { verified: !!task && await assembleRanges(task.outputDir, jobId, pageCount, signal) }
    },
    'compute:normalize-parser': async (request, signal) => {
      const payload = request.payload as { task: CopilotixTask; extractedDir: string; jobId?: string }
      return normalizeParserOutput(payload.task, payload.extractedDir, repository(), payload.jobId, signal)
    },
    'compute:repair-text-layer': async (request, signal) => {
      const payload = coreRepairTextLayerPayloadSchema.parse(request.payload)
      return repairParsedTextLayer(payload.taskId, repository(), signal)
    },
    'compute:rebuild-mappings': async (request) => {
      const payload = request.payload as { taskId: string; outputDir: string }
      await rebuildMappings(payload.taskId, payload.outputDir, repository())
      return { rebuilt: true }
    }
  }
  return { handlers }
}
