import { atomicWrite, prepareUnits } from './planIO'
import { documentModels } from '@features/document/utility'
import { prepareReaderMarkdown, READER_MARKDOWN_FORMAT_VERSION } from '@platform/markdown/core/standardMarkdown'
import { lstat, mkdir, readFile, rm } from 'node:fs/promises'
import type { TranslationBatchBlock, TranslationBatchCommit, TranslationCacheEntry } from '../contract/translationBatch'
import { BLOCK_MAPPING_VERSION } from '@features/parsing/core'
import type { AlignedMarkdownBlock } from '@features/document/core'
import type { BlockMapping } from '@features/document/contract/blocks'
import type { TranslationBlockRecord, TranslationProviderId } from '@features/document/contract/translation'
import { resolveMarkdownEdits, type MarkdownEditsFile } from '@features/document/contract/markdownEdits'
import { readMarkdownEditsFile } from '@features/document/runtime'
import { MARKDOWN_MAPPING_ALGORITHM_VERSION, TABLE_TRANSLATION_CACHE_VERSION, TABLE_TRANSLATION_PROTOCOL, TRANSLATION_PIPELINE_VERSION, plainTranslationResponseSchema, tableTranslationRequestSchema, tableTranslationResponseSchema, translationCacheKey, translationPlanFinalizeResultSchema, translationPlanListResultSchema, translationPlanOpenResultSchema, translationPlanResponseEnvelopeSchema, type PlainTranslationRequest, type PlainTranslationResponse, type TableTextSegment, type TableTranslationResponse, type TranslationPlanFinalizeResult, type TranslationPlanListResult, type TranslationPlanMutationResult, type TranslationPlanOpenResult, type TranslationPlanResponse, type TranslationPlanWorkDescriptor } from '../contract/translationPlanProtocol'
import { applyTableTranslation, buildTableTranslationUnits, type TableTranslationUnit } from './tableTranslation'
import { PathPolicy } from '@platform/files/runtime/pathPolicy'
import type { PathPolicyPort } from '@platform/files/contract/pathPolicyPort'
import type { TranslationJobBinding, V2TaskRepositoryCompat } from '@features/library/utility'
import { processor, MAX_TRANSLATION_BATCH_ITEMS, isAutomaticUnit, countsFor, mutationFor, checkpointFor, collectPlainSegments, normalizeTranslatedText, buildReferenceActions, translationBlockId, stableUuid, sha256, joinMarkdownBlocks, unitMarkdownMap, legacyCacheKey, assertPersistableTranslationBatch, translationBatchFits, assertTranslationBatchSize, planKey, normalizeCursor, normalizeLimit, parseJson, isRecord, isPlanMetadata, isTranslationProviderId, arraysEqual, nestedArraysEqual, isAbsolutePath, syncDirectory, type TranslationPlanRepository, type TranslationPlanManagerOptions, type UnitState, type PlanState, type PlanMetadata, type PreviousManifest } from './planModel'
export type { TranslationPlanRepository, TranslationPlanManagerOptions } from './planModel'

/**
 * Durable, restartable translation planning owned by the utility process.
 * Documents and responses remain on disk; only bounded metadata crosses the
 * eventual RPC boundary.
 */
export class MarkdownTranslationPlanManager {
  private readonly plans = new Map<string, PlanState>()
  private readonly metadataWriteTails = new Map<string, Promise<void>>()
  private readonly blockMappingVersion: number
  private readonly outputRoot: string | undefined

  constructor(
    private readonly repository: TranslationPlanRepository | V2TaskRepositoryCompat,
    private readonly pathPolicy: PathPolicyPort = new PathPolicy(),
    options: TranslationPlanManagerOptions = {}
  ) {
    this.blockMappingVersion = options.blockMappingVersion ?? BLOCK_MAPPING_VERSION
    this.outputRoot = options.outputRoot
  }

  async open(taskId: string, jobId: string): Promise<TranslationPlanOpenResult> {
    const binding = this.repository.requireTranslationJobBinding(taskId, jobId)
    await this.assertBindingOutputDir(binding)
    await mkdir(binding.outputDir, { recursive: true })
    const model = await documentModels.ensureBase(taskId, binding.outputDir)
    const sourceMarkdown = model.markdown
    const mappings = model.mappings
    // The reader's edit layer: edited originals are translated as edited, deleted blocks not at all.
    // Its fingerprint joins the source hash so an edit rebuilds the plan; unchanged units still hit the cache.
    const edits = await readMarkdownEditsFile(binding.outputDir, taskId)
    const editFingerprint = edits.blocks.filter((entry) => entry.original || entry.deletedAt || entry.retranslateAt)
      .map((entry) => [entry.index, entry.baseHash, entry.original?.markdown ?? null, Boolean(entry.deletedAt), entry.retranslateAt ?? null])
    // A run started for edited or re-requested paragraphs keeps every other paragraph's finished translation.
    const previous = binding.checkpoint.reason === 'edited' ? await this.readPreviousManifest(binding.outputDir, taskId, jobId) : null
    const sourceHash = editFingerprint.length ? sha256(`${sourceMarkdown}\u0000${JSON.stringify(editFingerprint)}`) : sha256(sourceMarkdown)
    const mappingHash = sha256(JSON.stringify({ version: this.blockMappingVersion, mappings }))
    const key = planKey(taskId, jobId)
    const planPath = this.resolveOutputPath(binding.outputDir, `.translation/${jobId}/plan.json`)
    const existingMetadata = await this.readMetadata(planPath)
    const candidate = this.buildState(binding, sourceMarkdown, model.content, model.sourceVersion, edits.revision, mappings, sourceHash, mappingHash, existingMetadata, editFingerprint.length ? edits : null, previous)
    const planMatches = existingMetadata !== null && this.metadataMatches(existingMetadata, candidate)

    // Refresh directory entries once per directory, after all independent
    // files have individually synced and been renamed, before the first
    // SQLite commit or publication of plan.json. No reader can see this
    // candidate before the barrier.
    const directories = new Set<string>()
    if (!planMatches) {
      await this.removeExactJobPlan(binding.outputDir, jobId)
      await mkdir(candidate.jobRoot, { recursive: true })
      await this.writeInitialFiles(candidate, directories)
    } else {
      await this.prepareExistingFiles(candidate, existingMetadata!, directories)
    }

    const savedBlocks = this.repository.listTranslationBlocks(taskId, jobId)
    // A manual retry must reach failed units even when the plan is rebuilt because the
    // source changed in between (e.g. a text-layer repair rewrote full.md).
    const attemptChanged = existingMetadata !== null && existingMetadata.attempt !== binding.attempt
    // A retry can restart after its pending plan is saved but before any
    // provider result replaces the previous attempt's failed DB records.
    const pendingUnits = new Set(planMatches ? candidate.units.filter((unit) => unit.status === 'pending').map((unit) => unit.descriptor.unitId) : [])
    await this.restorePersistedBlocks(candidate, savedBlocks, directories, attemptChanged, pendingUnits)
    for (const path of directories) await syncDirectory(path)
    if (!planMatches) await syncDirectory(candidate.jobRoot)
    await this.persistAutoCompleted(candidate, savedBlocks)
    await this.writeMetadata(candidate)
    this.plans.set(key, candidate)
    const counts = countsFor(candidate)
    return translationPlanOpenResultSchema.parse({
      planId: candidate.planId,
      taskId,
      jobId,
      sourceHash,
      reused: planMatches,
      ...counts
    })
  }

  async listWork(taskId: string, jobId: string, cursor = 0, limit = 32): Promise<TranslationPlanListResult> {
    const state = await this.ensurePlan(taskId, jobId)
    const start = normalizeCursor(cursor)
    const count = normalizeLimit(limit)
    const items = state.units.slice(start, start + count).map((unit) => ({ ...unit.descriptor, status: unit.status }))
    const nextCursor = start + items.length < state.units.length ? start + items.length : null
    return translationPlanListResultSchema.parse({ items, nextCursor, counts: countsFor(state) })
  }

  /** Try a utility-side cache entry. A miss leaves the unit pending. */
  async tryCache(
    taskId: string,
    jobId: string,
    unitId: string,
    provider: TranslationProviderId,
    model: string
  ): Promise<TranslationPlanMutationResult> {
    const state = await this.ensurePlan(taskId, jobId)
    const unit = this.requireUnit(state, unitId)
    if (unit.status !== 'pending') return mutationFor(state, unit)

    const keys = [
      translationCacheKey(unit.descriptor.sourceHash, provider, model, unit.descriptor.kind),
      legacyCacheKey(unit.descriptor.sourceHash, provider, model, unit.descriptor.kind)
    ]
    const seen = new Set<string>()
    for (const cacheKey of keys) {
      if (seen.has(cacheKey)) continue
      seen.add(cacheKey)
      const cached = this.repository.getCache(cacheKey)
      if (!cached) continue
      try {
        if (unit.descriptor.kind === 'table') {
          const parsed = parseJson(cached)
          if (!isRecord(parsed) || parsed.version !== TABLE_TRANSLATION_CACHE_VERSION || parsed.sourceHash !== unit.descriptor.sourceHash) continue
          const response = tableTranslationResponseSchema.parse(parsed.response)
          await this.applyTableResponse(state, unit, response, provider, model)
        } else {
          if (!cached.trim()) continue
          // Preserve the complete cached Markdown, including intentional
          // leading/trailing whitespace; only use trim for the emptiness test.
          await this.completeUnit(state, unit, unitMarkdownMap(unit, cached), provider, model)
        }
        return mutationFor(state, unit)
      } catch {
        // Invalid/stale cache entries are ignored; a provider can fill the unit.
      }
    }
    return mutationFor(state, unit)
  }

  async apply(
    taskId: string,
    jobId: string,
    unitId: string,
    responsePath?: string,
    provider: TranslationProviderId | null = null,
    model: string | null = null
  ): Promise<TranslationPlanMutationResult> {
    const state = await this.ensurePlan(taskId, jobId)
    const unit = this.requireUnit(state, unitId)
    if (unit.status !== 'pending') return mutationFor(state, unit)
    const selectedPath = responsePath ?? unit.descriptor.responsePath
    if (selectedPath !== unit.descriptor.responsePath) throw new Error('翻译响应路径与计划不匹配')
    const absolute = this.resolvePlanPath(state, selectedPath)
    const raw = await readFile(absolute, 'utf8')
    const value = parseJson(raw)
    const response = this.parseResponse(value, unit)
    if (unit.descriptor.kind === 'table') {
      await this.applyTableResponse(state, unit, response as TableTranslationResponse, provider, model)
    } else {
      const plain = response as PlainTranslationResponse
      const translated = this.applyPlainResponse(unit, plain)
      await this.completeUnit(state, unit, new Map([[unit.blockIds[0]!, translated]]), provider, model)
    }
    return mutationFor(state, unit)
  }

  async fail(
    taskId: string,
    jobId: string,
    unitId: string,
    error = '翻译失败'
  ): Promise<TranslationPlanMutationResult> {
    const state = await this.ensurePlan(taskId, jobId)
    const unit = this.requireUnit(state, unitId)
    if (unit.status === 'failed') return mutationFor(state, unit)
    const message = String(error).replace(/\p{Cc}/gu, ' ').trim().slice(0, 32_768) || '翻译失败'
    const output = new Map(unit.blockIds.map((blockId, index) => [blockId, unit.sourceMarkdowns[index] ?? '']))
    await this.writeUnitResults(state, unit, output)
    unit.status = 'failed'
    unit.error = message
    unit.provider = null
    unit.model = null
    await this.commitUnit(state, unit)
    await this.writeMetadata(state)
    return mutationFor(state, unit)
  }

  async finalize(taskId: string, jobId: string): Promise<TranslationPlanFinalizeResult> {
    const state = await this.ensurePlan(taskId, jobId)
    if (state.units.some((unit) => unit.status === 'pending')) throw new Error('翻译计划尚未完成')

    const orderedMarkdown = new Array<string>(state.sourceBlocks.length).fill('')
    const manifestBlocks: Array<Record<string, unknown>> = []
    for (const unit of state.units) {
      for (let index = 0; index < unit.blockIds.length; index += 1) {
        const blockId = unit.blockIds[index]!
        const resultPath = unit.blockResultPaths[index]!
        const markdown = prepareReaderMarkdown(await readFile(this.resolvePlanPath(state, resultPath), 'utf8')).trimEnd()
        const sourceIndex = unit.sourceIndexes[index]
        if (sourceIndex !== undefined) orderedMarkdown[sourceIndex] = markdown
        manifestBlocks.push({
          blockId,
          sourceIndex,
          mappingIds: unit.mappingIds[index] ?? [],
          sourceHash: sha256(unit.sourceMarkdowns[index] ?? ''),
          markdown,
          provider: unit.provider,
          model: unit.model,
          status: unit.status,
          error: unit.status === 'failed' ? unit.error : null
        })
      }
    }

    const translated = joinMarkdownBlocks(orderedMarkdown)
    const failedBlockIds = state.units
      .filter((unit) => unit.status === 'failed')
      .flatMap((unit) => unit.blockIds)
    const translatedRelativePath = 'full.zh-CN.md'
    const manifestRelativePath = 'translation.manifest.json'
    const checkpointRelativePath = 'translation.checkpoint.json'
    const manifest = {
      sourceVersion: state.sourceVersion,
      version: 2,
      mappingAlgorithmVersion: MARKDOWN_MAPPING_ALGORITHM_VERSION,
      markdownFormat: READER_MARKDOWN_FORMAT_VERSION,
      blockMappingVersion: this.blockMappingVersion,
      taskId,
      jobId,
      targetLanguage: 'zh-CN',
      preferredProvider: state.binding.translationProvider,
      translationPipelineVersion: TRANSLATION_PIPELINE_VERSION,
      tableTranslationProtocol: TABLE_TRANSLATION_PROTOCOL,
      // Lets a later run tell which retranslation requests this result already honoured.
      generatedAt: new Date().toISOString(),
      failedBlockIds,
      // Units are constructed in source order and table attachments retain
      // their source indexes, so preserve that order without an O(n log n)
      // final sort.
      blocks: manifestBlocks
    }
    const counts = countsFor(state)
    const checkpoint = {
      taskId,
      jobId,
      totalBlocks: counts.total,
      completedBlocks: counts.completed,
      failedBlocks: counts.failed,
      failedBlockIds: failedBlockIds.slice(0, 64),
      updatedAt: new Date().toISOString()
    }
    await this.atomicOutputWrite(state, translatedRelativePath, `${translated}`)
    await this.atomicOutputWrite(state, manifestRelativePath, `${JSON.stringify(manifest, null, 2)}\n`)
    await this.atomicOutputWrite(state, checkpointRelativePath, `${JSON.stringify(checkpoint, null, 2)}\n`)

    const translatedHash = sha256(translated)
    const manifestText = `${JSON.stringify(manifest, null, 2)}\n`
    const checkpointText = `${JSON.stringify(checkpoint, null, 2)}\n`
    const manifestHash = sha256(manifestText)
    const checkpointHash = sha256(checkpointText)
    if (this.repository.recordArtifactRevision) {
      await Promise.resolve(this.repository.recordArtifactRevision(
        taskId,
        'translated_markdown',
        this.resolveOutputPath(state.root, translatedRelativePath),
        translatedHash,
        { version: 2, jobId },
        jobId
      ))
      await Promise.resolve(this.repository.recordArtifactRevision(
        taskId,
        'manifest',
        this.resolveOutputPath(state.root, manifestRelativePath),
        manifestHash,
        { version: 2, jobId },
        jobId
      ))
    }
    const result = {
      ...counts,
      status: failedBlockIds.length > 0 ? 'partial' as const : 'succeeded' as const,
      failedBlockIdsSample: failedBlockIds.slice(0, 64),
      translatedRelativePath,
      manifestRelativePath,
      checkpointRelativePath,
      hashes: { translated: translatedHash, manifest: manifestHash, checkpoint: checkpointHash }
    }
    const validated = translationPlanFinalizeResultSchema.parse(result)
    // Final artifacts and checkpoints are durable. Release the full Markdown
    // and table AST; a later retry reopens the same on-disk plan as before.
    const key = planKey(taskId, jobId)
    if (this.plans.get(key) === state) this.plans.delete(key)
    return validated
  }

  private async ensurePlan(taskId: string, jobId: string): Promise<PlanState> {
    const existing = this.plans.get(planKey(taskId, jobId))
    if (existing) {
      const binding = this.repository.requireTranslationJobBinding(taskId, jobId)
      if (binding.outputDir === existing.binding.outputDir && binding.attempt === existing.binding.attempt) {
        const [base, edits] = await Promise.all([documentModels.ensureBase(taskId, binding.outputDir), readMarkdownEditsFile(binding.outputDir, taskId)])
        if (base.sourceVersion !== existing.sourceVersion || edits.revision !== existing.editRevision) throw new Error('文档或编辑版本已变化，请重新执行翻译；已完成结果保留')
        return existing
      }
    }
    await this.open(taskId, jobId)
    const state = this.plans.get(planKey(taskId, jobId))
    if (!state) throw new Error('翻译计划未打开')
    return state
  }

  private buildState(
    binding: TranslationJobBinding,
    sourceMarkdown: string,
    canonical: AlignedMarkdownBlock[],
    sourceVersion: string,
    editRevision: number,
    mappings: BlockMapping[],
    sourceHash: string,
    mappingHash: string,
    existing: PlanMetadata | null,
    edits: MarkdownEditsFile | null = null,
    previous: PreviousManifest | null = null
  ): PlanState {
    const sourceBlocks = canonical.map(block => ({ ...block }))
    const deleted = new Set<number>()
    /** Blocks the user asked to translate again, with the time of the request. */
    const requested = new Map<number, string>()
    if (edits) {
      // Positions are the reader's; both alignments split the Markdown identically.
      const { byIndex } = resolveMarkdownEdits(canonical, edits, sha256, sourceVersion)
      for (const [index, entry] of byIndex) {
        if (!sourceBlocks[index]) continue
        if (entry.deletedAt) deleted.add(index)
        else if (entry.original) sourceBlocks[index] = { ...sourceBlocks[index]!, markdown: entry.original.markdown }
        if (entry.retranslateAt && !entry.deletedAt) requested.set(index, entry.retranslateAt)
      }
    }
    const referenceActions = buildReferenceActions(sourceBlocks, mappings)
    const tableUnits = buildTableTranslationUnits(sourceBlocks, mappings)
    const tableBySourceIndex = new Map<number, TableTranslationUnit>()
    const tableStarts = new Set<number>()
    for (const tableUnit of tableUnits) {
      const start = Math.min(...tableUnit.blocks.map((block) => block.sourceIndex))
      tableStarts.add(start)
      for (const block of tableUnit.blocks) tableBySourceIndex.set(block.sourceIndex, tableUnit)
    }

    const units: UnitState[] = []
    for (let sourceIndex = 0; sourceIndex < sourceBlocks.length; sourceIndex += 1) {
      const sourceBlock = sourceBlocks[sourceIndex]!
      if (deleted.has(sourceIndex) && !tableBySourceIndex.has(sourceIndex)) {
        const unitId = stableUuid(`plain|${binding.taskId}|${binding.jobId}|${sourceIndex}|deleted`)
        units.push(this.makePlainUnit(binding, sourceBlock, sourceIndex, unitId, [], 'completed', ''))
        continue
      }
      const referenceMarkdown = referenceActions.get(sourceIndex)
      if (referenceMarkdown !== undefined) {
        const unitId = stableUuid(`plain|${binding.taskId}|${binding.jobId}|${sourceIndex}|reference`)
        units.push(this.makePlainUnit(binding, sourceBlock, sourceIndex, unitId, [], 'completed', referenceMarkdown))
        continue
      }
      const tableUnit = tableBySourceIndex.get(sourceIndex)
      if (tableUnit) {
        if (tableStarts.has(sourceIndex)) units.push(this.makeTableUnit(binding, tableUnit))
        continue
      }
      const unitId = stableUuid(`plain|${binding.taskId}|${binding.jobId}|${sourceIndex}|${sourceBlock.mappingIds.join('|')}`)
      const requestedAt = requested.get(sourceIndex)
      const prior = previous?.blocks.get(sourceIndex)
      const carried = prior && prior.sourceHash === sha256(sourceBlock.markdown) && (!requestedAt || (previous!.generatedAt !== null && previous!.generatedAt > requestedAt)) ? prior : null
      if (carried?.status === 'completed') {
        const reused = this.makePlainUnit(binding, sourceBlock, sourceIndex, unitId, [], 'completed', carried.markdown)
        reused.provider = carried.provider
        reused.model = carried.model
        units.push(reused)
        continue
      }
      const tree = processor.parse(sourceBlock.markdown)
      const plainBindings = collectPlainSegments(tree, unitId)
      const segments = plainBindings.map(({ id, source }) => ({ id, text: source }))
      const status = segments.length === 0 ? 'completed' : 'pending'
      // A requested retranslation must not be answered from the cache; the salted key is cached afresh.
      const unit = this.makePlainUnit(binding, sourceBlock, sourceIndex, unitId, segments, status, undefined, requestedAt)
      // A single-paragraph rerun leaves earlier failures failed (a normal retry still reaches them).
      if (carried?.status === 'failed' && status === 'pending') {
        unit.status = 'failed'
        unit.descriptor.status = 'failed'
        unit.error = carried.error ?? '翻译失败'
      }
      units.push(unit)
    }

    const expectedPlanId = stableUuid(`plan|${binding.taskId}|${binding.jobId}|${binding.translationProvider}`)
    const planId = existing?.planId === expectedPlanId ? existing.planId : expectedPlanId
    const state: PlanState = {
      sourceVersion, editRevision,
      binding,
      taskId: binding.taskId,
      jobId: binding.jobId,
      root: binding.outputDir,
      jobRoot: this.resolveOutputPath(binding.outputDir, `.translation/${binding.jobId}`),
      planPath: this.resolveOutputPath(binding.outputDir, `.translation/${binding.jobId}/plan.json`),
      planId,
      sourceHash,
      mappingHash,
      sourceMarkdown,
      sourceBlocks,
      mappings,
      units,
      unitById: new Map(),
      blockToUnit: new Map()
    }
    for (const unit of units) {
      state.unitById.set(unit.descriptor.unitId, unit)
      for (let index = 0; index < unit.blockIds.length; index += 1) state.blockToUnit.set(unit.blockIds[index]!, { unit, index })
    }
    return state
  }

  /** Completed blocks of the paper's last translation run, by source position. */
  private async readPreviousManifest(root: string, taskId: string, jobId: string): Promise<PreviousManifest | null> {
    let value: unknown
    try { value = JSON.parse(await this.readOutputFile(root, 'translation.manifest.json')) } catch { return null }
    if (!isRecord(value) || value.version !== 2 || value.taskId !== taskId || value.jobId === jobId || value.translationPipelineVersion !== TRANSLATION_PIPELINE_VERSION ||
      value.mappingAlgorithmVersion !== MARKDOWN_MAPPING_ALGORITHM_VERSION || value.blockMappingVersion !== this.blockMappingVersion || !Array.isArray(value.blocks)) return null
    const blocks: PreviousManifest['blocks'] = new Map()
    for (const block of value.blocks as unknown[]) {
      if (!isRecord(block) || (block.status !== 'completed' && block.status !== 'failed') ||
        typeof block.sourceIndex !== 'number' || !Number.isInteger(block.sourceIndex) || typeof block.markdown !== 'string' || typeof block.sourceHash !== 'string') continue
      blocks.set(block.sourceIndex, { status: block.status, markdown: block.markdown, sourceHash: block.sourceHash, error: typeof block.error === 'string' ? block.error : null,
        provider: isTranslationProviderId(block.provider) ? block.provider : null, model: typeof block.model === 'string' ? block.model : null })
    }
    return { generatedAt: typeof value.generatedAt === 'string' ? value.generatedAt : null, blocks }
  }

  private makePlainUnit(
    binding: TranslationJobBinding,
    sourceBlock: AlignedMarkdownBlock,
    sourceIndex: number,
    unitId: string,
    segments: TableTextSegment[],
    status: TranslationPlanWorkDescriptor['status'],
    completedMarkdown?: string,
    cacheSalt?: string
  ): UnitState {
    const sourceHash = cacheSalt ? sha256(`${sourceBlock.markdown}\u0000retranslate:${cacheSalt}`) : sha256(sourceBlock.markdown)
    const blockId = translationBlockId(binding.taskId, sourceIndex, sourceBlock.mappingIds)
    const prefix = `.translation/${binding.jobId}`
    const requestPath = `${prefix}/requests/${unitId}.json`
    const responsePath = `${prefix}/responses/${unitId}.json`
    const resultPath = `${prefix}/results/${unitId}.md`
    const request: PlainTranslationRequest = {
      protocol: 'copilotix-translation-plain-v1',
      targetLanguage: 'zh-CN',
      unitId,
      sourceHash,
      segments
    }
    return {
      descriptor: { unitId, kind: 'plain', sourceHash, blockIds: [blockId], requestPath, responsePath, resultPath, status },
      blockIds: [blockId],
      sourceIndexes: [sourceIndex],
      mappingIds: [[...sourceBlock.mappingIds]],
      sourceMarkdowns: [sourceBlock.markdown],
      blockResultPaths: [`${prefix}/results/${blockId}.md`],
      request,
      status,
      provider: null,
      model: null,
      error: null,
      initialResults: [completedMarkdown ?? sourceBlock.markdown]
    }
  }

  private makeTableUnit(binding: TranslationJobBinding, tableUnit: TableTranslationUnit): UnitState {
    const sourceKey = tableUnit.blocks.map((block) => `${block.sourceIndex}\u0000${block.markdown}`).join('\u0000')
    const unitId = stableUuid(`table|${binding.taskId}|${binding.jobId}|${sourceKey}`)
    const sourceHash = sha256(sourceKey)
    const blockIds = tableUnit.blocks.map((block) => translationBlockId(binding.taskId, block.sourceIndex, block.mappingIds))
    const prefix = `.translation/${binding.jobId}`
    const requestPath = `${prefix}/requests/${unitId}.json`
    const responsePath = `${prefix}/responses/${unitId}.json`
    const resultPath = `${prefix}/results/${unitId}.md`
    const request = tableTranslationRequestSchema.parse(tableUnit.plan.request)
    return {
      descriptor: { unitId, kind: 'table', sourceHash, blockIds, requestPath, responsePath, resultPath, status: tableUnit.plan.hasTranslatableText ? 'pending' : 'completed' },
      blockIds: [...blockIds],
      sourceIndexes: tableUnit.blocks.map((block) => block.sourceIndex),
      mappingIds: tableUnit.blocks.map((block) => [...block.mappingIds]),
      sourceMarkdowns: tableUnit.blocks.map((block) => block.markdown),
      blockResultPaths: blockIds.map((blockId) => `${prefix}/results/${blockId}.md`),
      request,
      tablePlan: tableUnit.plan,
      status: tableUnit.plan.hasTranslatableText ? 'pending' : 'completed',
      provider: null,
      model: null,
      error: null,
      initialResults: tableUnit.blocks.map((block) => block.markdown)
    }
  }

  private metadataMatches(metadata: PlanMetadata, state: PlanState): boolean {
    if (
      metadata.formatVersion !== 1 || metadata.planId !== state.planId || metadata.taskId !== state.taskId || metadata.jobId !== state.jobId ||
      metadata.preferredProvider !== state.binding.translationProvider || metadata.sourceHash !== state.sourceHash || metadata.mappingHash !== state.mappingHash ||
      metadata.pipelineVersion !== TRANSLATION_PIPELINE_VERSION ||
      metadata.mappingAlgorithmVersion !== MARKDOWN_MAPPING_ALGORITHM_VERSION ||
      metadata.blockMappingVersion !== this.blockMappingVersion ||
      metadata.tableTranslationProtocol !== TABLE_TRANSLATION_PROTOCOL ||
      metadata.tableTranslationCacheVersion !== TABLE_TRANSLATION_CACHE_VERSION ||
      !Array.isArray(metadata.units) || metadata.units.length !== state.units.length
    ) return false
    return state.units.every((unit, index) => {
      const saved = metadata.units[index]
      return Boolean(saved) && saved!.unitId === unit.descriptor.unitId && saved!.kind === unit.descriptor.kind &&
        saved!.sourceHash === unit.descriptor.sourceHash && arraysEqual(saved!.blockIds, unit.descriptor.blockIds) &&
        saved!.requestPath === unit.descriptor.requestPath && saved!.responsePath === unit.descriptor.responsePath &&
        saved!.resultPath === unit.descriptor.resultPath && arraysEqual(saved!.resultBlockPaths, unit.blockResultPaths) &&
        arraysEqual(saved!.sourceIndexes, unit.sourceIndexes) && nestedArraysEqual(saved!.mappingIds, unit.mappingIds)
    })
  }

  private async writeInitialFiles(state: PlanState, directories: Set<string>): Promise<void> {
    const prefix = `.translation/${state.jobId}`
    for (const directory of ['blocks', 'requests', 'responses', 'results']) {
      await mkdir(this.resolvePlanPath(state, `${prefix}/${directory}`), { recursive: true })
    }
    await prepareUnits(state.units, async unit => {
      for (let index = 0; index < unit.blockIds.length; index += 1) {
        await this.atomicPlanWrite(state, `.translation/${state.jobId}/blocks/${unit.blockIds[index]!}.md`, unit.sourceMarkdowns[index] ?? '', directories)
      }
      await this.atomicPlanWrite(state, unit.descriptor.requestPath, `${JSON.stringify(unit.request, null, 2)}\n`, directories)
      // Automatic blocks are materialized once in restorePersistedBlocks.
    })
  }

  private async prepareExistingFiles(state: PlanState, metadata: PlanMetadata, directories: Set<string>): Promise<void> {
    const attemptChanged = metadata.attempt !== state.binding.attempt
    await prepareUnits(state.units, async (unit, index) => {
      const saved = metadata.units[index]!
      // A manual retry starts only failed units over. Completed units and a
      // same-attempt failed unit are durable and must survive utility restart.
      unit.status = attemptChanged && saved.status === 'failed' ? 'pending' : saved.status
      unit.descriptor.status = saved.status
      if (attemptChanged && saved.status === 'failed') unit.descriptor.status = 'pending'
      if (unit.status === 'completed' && !(await this.unitResultsExist(state, unit))) {
        unit.status = 'pending'
        unit.descriptor.status = 'pending'
      }
      for (let blockIndex = 0; blockIndex < unit.blockIds.length; blockIndex += 1) {
        const blockPath = `.translation/${state.jobId}/blocks/${unit.blockIds[blockIndex]!}.md`
        if (!(await this.fileExists(this.resolvePlanPath(state, blockPath)))) {
          await this.atomicPlanWrite(state, blockPath, unit.sourceMarkdowns[blockIndex] ?? '', directories)
        }
      }
      if (!(await this.fileExists(this.resolvePlanPath(state, unit.descriptor.requestPath)))) {
        await this.atomicPlanWrite(state, unit.descriptor.requestPath, `${JSON.stringify(unit.request, null, 2)}\n`, directories)
      }
    })
  }

  private async restorePersistedBlocks(state: PlanState, records: TranslationBlockRecord[], directories: Set<string>, attemptChanged = false, pendingUnits: ReadonlySet<string> = new Set()): Promise<void> {
    const byBlockId = new Map(records.filter((record) => record.jobId === undefined || record.jobId === state.jobId).map((record) => [record.blockId, record]))
    await prepareUnits(state.units, async unit => {
      // References, protected content and tables without text are local results.
      // They must remain complete even when no DB record exists yet, or an older
      // run incorrectly persisted them as failed.
      if (isAutomaticUnit(unit)) {
        await this.writeUnitResults(state, unit, new Map(unit.blockIds.map((id, index) => [id, unit.initialResults[index] ?? ''])), directories)
        unit.status = 'completed'
        unit.descriptor.status = 'completed'
        unit.provider = null
        unit.model = null
        unit.error = null
        return
      }
      const members = unit.blockIds.map((blockId, index) => ({ blockId, index, record: byBlockId.get(blockId) }))
      const completed = members.every(({ record, index }) => Boolean(record && record.status === 'completed' && record.sourceHash === sha256(unit.sourceMarkdowns[index] ?? '') && record.translatedMarkdown))
      const failed = members.every(({ record, index }) => Boolean(record && record.status === 'failed' && record.sourceHash === sha256(unit.sourceMarkdowns[index] ?? '')))
      if (completed) {
        const output = new Map(members.map(({ blockId, record }) => [blockId, record!.translatedMarkdown!]))
        await this.writeUnitResults(state, unit, output, directories)
        unit.status = 'completed'
        unit.descriptor.status = 'completed'
        unit.provider = members[0]!.record!.provider
        unit.model = members[0]!.record!.model
        unit.error = null
      } else if (failed && !attemptChanged && !pendingUnits.has(unit.descriptor.unitId)) {
        const output = new Map(members.map(({ blockId, index }) => [blockId, unit.sourceMarkdowns[index] ?? '']))
        await this.writeUnitResults(state, unit, output, directories)
        unit.status = 'failed'
        unit.descriptor.status = 'failed'
        unit.provider = null
        unit.model = null
        unit.error = members[0]!.record!.error ?? '翻译失败'
      } else if (unit.status === 'completed') {
        unit.status = 'pending'
        unit.descriptor.status = 'pending'
      }
    })
  }

  private async persistAutoCompleted(state: PlanState, records: TranslationBlockRecord[]): Promise<void> {
    const persisted = new Map(records.map((record) => [record.blockId, record]))
    for (const unit of state.units) {
      if (unit.status !== 'completed' || !isAutomaticUnit(unit)) continue
      if (unit.blockIds.every((blockId, index) => {
        const record = persisted.get(blockId)
        return record?.status === 'completed' && record.sourceHash === sha256(unit.sourceMarkdowns[index] ?? '') &&
          record.translatedMarkdown === unit.initialResults[index]
      })) continue
      await this.commitUnit(state, unit)
    }
  }

  private async applyTableResponse(
    state: PlanState,
    unit: UnitState,
    response: TableTranslationResponse,
    provider: TranslationProviderId | null,
    model: string | null
  ): Promise<void> {
    if (!unit.tablePlan) throw new Error('表格翻译计划缺失')
    applyTableTranslation(unit.tablePlan, response)
    unit.cacheResponse = response
    const output = new Map(unit.tablePlan.blocks.map((block, index) => [unit.blockIds[index]!, block.render()]))
    await this.completeUnit(state, unit, output, provider, model)
  }

  private applyPlainResponse(unit: UnitState, response: PlainTranslationResponse): string {
    const source = unit.sourceMarkdowns[0] ?? ''
    const tree = processor.parse(source)
    const bindings = collectPlainSegments(tree, unit.descriptor.unitId)
    const expected = unit.descriptor.kind === 'plain' && unit.request.protocol === 'copilotix-translation-plain-v1' ? unit.request.segments : []
    if (bindings.length !== expected.length || response.translations.length !== expected.length) throw new Error('普通翻译响应数量不匹配')
    const translations = new Map<string, string>()
    for (const segment of response.translations) {
      if (!expected.some((candidate) => candidate.id === segment.id) || translations.has(segment.id) || !segment.text.trim()) {
        throw new Error('普通翻译响应包含无效 segment')
      }
      translations.set(segment.id, segment.text)
    }
    for (const segment of expected) {
      const value = translations.get(segment.id)
      if (value === undefined) throw new Error('普通翻译响应缺少 segment')
    }
    bindings.forEach((binding) => {
      binding.node.value = normalizeTranslatedText(binding.source, translations.get(binding.id)!)
    })
    return String(processor.stringify(tree)).trimEnd()
  }

  private parseResponse(value: unknown, unit: UnitState): TranslationPlanResponse {
    const envelope = translationPlanResponseEnvelopeSchema.safeParse(value)
    if (envelope.success) {
      if (envelope.data.unitId !== unit.descriptor.unitId || envelope.data.kind !== unit.descriptor.kind || envelope.data.sourceHash !== unit.descriptor.sourceHash) {
        throw new Error('翻译响应 envelope 与计划不匹配')
      }
      return envelope.data.response
    }
    if (unit.descriptor.kind === 'plain') {
      const response = plainTranslationResponseSchema.parse(value)
      if (response.unitId !== unit.descriptor.unitId || response.sourceHash !== unit.descriptor.sourceHash) throw new Error('普通翻译响应与计划不匹配')
      return response
    }
    return tableTranslationResponseSchema.parse(value)
  }

  private async completeUnit(
    state: PlanState,
    unit: UnitState,
    output: Map<string, string>,
    provider: TranslationProviderId | null,
    model: string | null
  ): Promise<void> {
    await this.writeUnitResults(state, unit, output)
    const previous = {
      status: unit.status,
      descriptorStatus: unit.descriptor.status,
      provider: unit.provider,
      model: unit.model,
      error: unit.error,
      cacheResponse: unit.cacheResponse
    }
    unit.status = 'completed'
    unit.descriptor.status = 'completed'
    unit.provider = provider
    unit.model = model
    unit.error = null
    try {
      await this.commitUnit(state, unit)
      await this.writeMetadata(state)
    } catch (error) {
      // A size/protocol rejection must not leave the in-memory plan claiming
      // completion when its durable DB batch was never accepted.
      unit.status = previous.status
      unit.descriptor.status = previous.descriptorStatus
      unit.provider = previous.provider
      unit.model = previous.model
      unit.error = previous.error
      unit.cacheResponse = previous.cacheResponse
      throw error
    }
  }

  private async writeUnitResults(state: PlanState, unit: UnitState, output: Map<string, string>, batch?: Set<string>): Promise<void> {
    const directories = batch ?? new Set<string>()
    const ordered = unit.blockIds.map((blockId) => output.get(blockId) ?? '')
    for (let index = 0; index < unit.blockResultPaths.length; index += 1) {
      await this.atomicPlanWrite(state, unit.blockResultPaths[index]!, ordered[index] ?? '', directories)
    }
    await this.atomicPlanWrite(state, unit.descriptor.resultPath, joinMarkdownBlocks(ordered), directories)
    if (!batch) for (const path of directories) await syncDirectory(path)
  }

  private async commitUnit(state: PlanState, unit: UnitState): Promise<void> {
    const blocks: TranslationBatchBlock[] = unit.blockIds.map((blockId, index) => ({
      blockId,
      sourceHash: sha256(unit.sourceMarkdowns[index] ?? ''),
      sourceMarkdown: unit.sourceMarkdowns[index] ?? '',
      translatedMarkdown: null,
      provider: unit.status === 'completed' ? unit.provider : null,
      model: unit.status === 'completed' ? unit.model : null,
      status: unit.status,
      error: unit.status === 'failed' ? unit.error : null
    }))
    const translated = await Promise.all(blocks.map(async (block, index) => {
      if (unit.status !== 'completed') return block
      const markdown = await readFile(this.resolvePlanPath(state, unit.blockResultPaths[index]!), 'utf8')
      return { ...block, translatedMarkdown: markdown }
    }))
    await this.commitTranslationBatches({
      taskId: state.taskId,
      jobId: state.jobId,
      blocks: translated,
      cacheEntries: await this.cacheEntriesForUnit(state, unit),
      checkpoint: checkpointFor(state)
    })
  }

  /**
   * Commit utility-side batches using the exact wire payload limits.  The
   * utility repository is normally behind the RPC boundary, but keeping this
   * check here also prevents a future direct repository from constructing an
   * oversized batch or silently relying on SQLite TEXT's unbounded size.
   */
  private async commitTranslationBatches(input: TranslationBatchCommit): Promise<void> {
    assertPersistableTranslationBatch(input)
    let blockIndex = 0
    let cacheIndex = 0
    while (blockIndex < input.blocks.length || cacheIndex < input.cacheEntries.length) {
      const blocks: TranslationBatchBlock[] = []
      const cacheEntries: TranslationCacheEntry[] = []

      // A successful unit's cache entry and its blocks must share the first
      // transaction.  If that complete batch cannot fit, fail before any DB
      // mutation while leaving all plan files available for recovery.
      if (blockIndex < input.blocks.length && cacheIndex < input.cacheEntries.length) {
        const firstBlocks = [input.blocks[blockIndex]!]
        const firstCacheEntries = [input.cacheEntries[cacheIndex]!]
        const firstBatch = this.translationBatch({ ...input, blocks: firstBlocks, cacheEntries: firstCacheEntries })
        assertTranslationBatchSize(firstBatch)
        blocks.push(input.blocks[blockIndex]!)
        cacheEntries.push(input.cacheEntries[cacheIndex]!)
        blockIndex += 1
        cacheIndex += 1
      }

      let progressed = blocks.length > 0 || cacheEntries.length > 0
      while (blockIndex < input.blocks.length && blocks.length < MAX_TRANSLATION_BATCH_ITEMS) {
        const candidate = this.translationBatch({
          ...input,
          blocks: [...blocks, input.blocks[blockIndex]!],
          cacheEntries
        })
        if (!translationBatchFits(candidate)) break
        blocks.push(input.blocks[blockIndex]!)
        blockIndex += 1
        progressed = true
      }
      while (cacheIndex < input.cacheEntries.length && cacheEntries.length < MAX_TRANSLATION_BATCH_ITEMS) {
        const candidate = this.translationBatch({
          ...input,
          blocks,
          cacheEntries: [...cacheEntries, input.cacheEntries[cacheIndex]!]
        })
        if (!translationBatchFits(candidate)) break
        cacheEntries.push(input.cacheEntries[cacheIndex]!)
        cacheIndex += 1
        progressed = true
      }

      if (!progressed) {
        throw new Error('翻译批次 UTF-8 大小超过 768KiB，或单个持久化字段超过 262KiB')
      }
      this.repository.commitTranslationBatch(this.translationBatch({ ...input, blocks, cacheEntries }))
    }
  }

  private translationBatch(input: TranslationBatchCommit): TranslationBatchCommit {
    return {
      taskId: input.taskId,
      jobId: input.jobId,
      blocks: input.blocks,
      cacheEntries: input.cacheEntries,
      ...(input.checkpoint ? { checkpoint: input.checkpoint } : {})
    }
  }

  private async cacheEntriesForUnit(state: PlanState, unit: UnitState): Promise<TranslationCacheEntry[]> {
    if (unit.status !== 'completed' || !unit.provider || !unit.model) return []
    let translated: string
    if (unit.descriptor.kind === 'table') {
      if (!unit.cacheResponse) return []
      translated = JSON.stringify({
        version: TABLE_TRANSLATION_CACHE_VERSION,
        sourceHash: unit.descriptor.sourceHash,
        response: unit.cacheResponse
      })
    } else {
      // Cache the complete rendered Markdown unit (including its normalized
      // trailing newline), never the provider-facing segment list.
      translated = await readFile(this.resolvePlanPath(state, unit.descriptor.resultPath), 'utf8')
    }
    return [{
      // Keep the persisted key byte-for-byte compatible with the pre-plan
      // pipeline.  New protocol keys remain readable for forward/backward
      // compatibility, but writes must continue to hit the legacy cache.
      cacheKey: legacyCacheKey(unit.descriptor.sourceHash, unit.provider, unit.model, unit.descriptor.kind),
      translated,
      provider: unit.provider,
      model: unit.model
    }]
  }

  private async unitResultsExist(state: PlanState, unit: UnitState): Promise<boolean> {
    return (await Promise.all(unit.blockResultPaths.map((path) => this.fileExists(this.resolvePlanPath(state, path))))).every(Boolean)
  }

  private async writeMetadata(state: PlanState): Promise<void> {
    const key = planKey(state.taskId, state.jobId)
    const previous = this.metadataWriteTails.get(key) ?? Promise.resolve()
    const next = previous.then(() => this.writeMetadataNow(state), () => this.writeMetadataNow(state))
    const tail = next.then(() => undefined, () => undefined)
    this.metadataWriteTails.set(key, tail)
    try {
      await next
    } finally {
      if (this.metadataWriteTails.get(key) === tail) {
        this.metadataWriteTails.delete(key)
      }
    }
  }

  /** Serialize replacement of one plan.json on Windows and other platforms. */
  private async writeMetadataNow(state: PlanState): Promise<void> {
    const metadata: PlanMetadata = {
      formatVersion: 1,
      planId: state.planId,
      taskId: state.taskId,
      jobId: state.jobId,
      attempt: state.binding.attempt,
      preferredProvider: state.binding.translationProvider,
      sourceHash: state.sourceHash,
      mappingHash: state.mappingHash,
      pipelineVersion: TRANSLATION_PIPELINE_VERSION,
      mappingAlgorithmVersion: MARKDOWN_MAPPING_ALGORITHM_VERSION,
      blockMappingVersion: this.blockMappingVersion,
      tableTranslationProtocol: TABLE_TRANSLATION_PROTOCOL,
      tableTranslationCacheVersion: TABLE_TRANSLATION_CACHE_VERSION,
      units: state.units.map((unit) => ({
        unitId: unit.descriptor.unitId,
        kind: unit.descriptor.kind,
        sourceHash: unit.descriptor.sourceHash,
        blockIds: [...unit.blockIds],
        requestPath: unit.descriptor.requestPath,
        responsePath: unit.descriptor.responsePath,
        resultPath: unit.descriptor.resultPath,
        resultBlockPaths: [...unit.blockResultPaths],
        sourceIndexes: [...unit.sourceIndexes],
        mappingIds: unit.mappingIds.map((ids) => [...ids]),
        status: unit.status
      }))
    }
    await this.atomicPlanWrite(state, `.translation/${state.jobId}/plan.json`, `${JSON.stringify(metadata, null, 2)}\n`)
  }

  private async readMetadata(path: string): Promise<PlanMetadata | null> {
    try {
      const parsed = parseJson(await readFile(path, 'utf8'))
      return isPlanMetadata(parsed) ? parsed : null
    } catch {
      return null
    }
  }

  private async readOutputFile(root: string, relativePath: string): Promise<string> {
    const path = this.resolveOutputPath(root, relativePath)
    const info = await lstat(path)
    if (!info.isFile()) throw new Error('翻译输入不是普通文件')
    return readFile(path, 'utf8')
  }

  private resolveOutputPath(root: string, relativePath: string): string {
    if (!relativePath || relativePath.includes('\0') || relativePath.includes('\\') || isAbsolutePath(relativePath) || relativePath.split('/').some((part) => part === '..' || part.length === 0)) {
      throw new Error('翻译路径无效')
    }
    return this.pathPolicy.resolveChild(root, relativePath)
  }

  private resolvePlanPath(state: PlanState, relativePath: string): string {
    const prefix = `.translation/${state.jobId}/`
    if (!relativePath.startsWith(prefix) || relativePath.includes('\\') || relativePath.split('/').some((part) => part === '..' || part.length === 0)) {
      throw new Error('计划路径无效')
    }
    return this.pathPolicy.resolveChild(state.root, relativePath)
  }

  private async removeExactJobPlan(root: string, jobId: string): Promise<void> {
    const jobRoot = this.pathPolicy.resolveChild(root, `.translation/${jobId}`)
    await rm(jobRoot, { recursive: true, force: true })
  }

  private async atomicPlanWrite(state: PlanState, relativePath: string, content: string, directories?: Set<string>): Promise<void> {
    await atomicWrite(this.resolvePlanPath(state, relativePath), content, directories)
  }

  private async atomicOutputWrite(state: PlanState, relativePath: string, content: string): Promise<void> {
    await atomicWrite(this.resolveOutputPath(state.root, relativePath), content)
  }

  private async fileExists(path: string): Promise<boolean> {
    try {
      const info = await lstat(path)
      return info.isFile()
    } catch {
      return false
    }
  }

  private requireUnit(state: PlanState, unitId: string): UnitState {
    const unit = state.unitById.get(unitId)
    if (!unit) throw new Error('翻译单元不存在')
    return unit
  }

  private async assertBindingOutputDir(binding: TranslationJobBinding): Promise<void> {
    if (!this.outputRoot) return
    await mkdir(this.outputRoot, { recursive: true })
    const documentsRoot = this.pathPolicy.resolveChild(this.outputRoot, 'documents-v2')
    await mkdir(documentsRoot, { recursive: true })
    const expected = this.pathPolicy.resolveChild(documentsRoot, binding.taskId)
    const candidate = this.pathPolicy.resolveChild(this.outputRoot, binding.outputDir)
    if (candidate !== expected) throw new Error('翻译作业输出目录不在配置的文档根目录内')
  }
}
