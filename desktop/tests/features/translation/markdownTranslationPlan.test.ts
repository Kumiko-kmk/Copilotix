import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BLOCK_MAPPING_VERSION } from '@features/parsing/core/blockMapping'
import type { TranslationBatchCommit } from '@features/translation/contract/translationBatch'
import type { CopilotixTask } from '@features/library/contract/documentTypes'
import { flattenSegments, TRANSLATION_PIPELINE_VERSION, type PlainTranslationRequest, type TableTranslationRequest } from '@features/translation/contract/translationPlanProtocol'
import type { PlanMetadata } from '../../../src/features/translation/utility/planModel'
import { MarkdownTranslationPlanManager } from '../../../src/features/translation/utility/markdownTranslationPlan'
import { V2Database } from '../../../src/platform/database/utility/v2Database'
import { V2TaskRepositoryCompat } from '../../../src/features/library/utility/v2TaskRepositoryCompat'
import { PathPolicy } from '@platform/files/runtime/pathPolicy'
import { documentModels } from '@features/document/utility'

const TASK_ID = '11111111-1111-4111-8111-111111111111'
const roots: string[] = []

interface Fixture {
  root: string
  outputDir: string
  database: V2Database
  repository: V2TaskRepositoryCompat
  task: CopilotixTask
  jobId: string
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function createFixture(markdown: string): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), 'copilotix-translation-plan-'))
  roots.push(root)
  const outputDir = join(root, 'document')
  await mkdir(outputDir, { recursive: true })
  await writeFile(join(outputDir, 'full.md'), markdown, 'utf8')
  await writeFile(join(outputDir, 'block_list.json'), JSON.stringify({ version: BLOCK_MAPPING_VERSION, mappings: [] }), 'utf8')

  const database = new V2Database(join(root, 'copilotix-desktop-v2.sqlite3'))
  const repository = new V2TaskRepositoryCompat(database)
  const now = '2026-01-01T00:00:00.000Z'
  const task: CopilotixTask = {
    id: TASK_ID,
    originalName: 'paper.pdf',
    title: null,
    name: 'paper.pdf',
    sourcePath: join(outputDir, 'original.pdf'),
    sourceHash: 'fixture-source-hash',
    outputDir,
    status: 'uploading',
    progress: 0,
    translationProvider: 'qwen',
    remoteBatchId: null,
    remoteDataId: null,
    remoteResultUrl: null,
    error: null,
    createdAt: now,
    updatedAt: now
  }
  repository.insertTask(task)
  repository.updateTask(task.id, { status: 'translating', progress: 0 })
  const row = database.connection.prepare(
    "SELECT id FROM jobs WHERE document_id=? AND kind='translate'"
  ).get(task.id) as { id: string } | undefined
  if (!row) throw new Error('fixture translate job was not created')
  return { root, outputDir, database, repository, task, jobId: row.id }
}

function absolutePath(root: string, relativePath: string): string {
  return join(root, ...relativePath.split('/'))
}

async function readJson<T = unknown>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, 'utf8')) as T
}

function closeFixture(fixture: Fixture): void {
  fixture.repository.close()
}

describe('utility markdown translation plan manager', () => {
  it('uses the registered document source for both plan identity and translation content', async () => {
    const fixture = await createFixture('# Stale conventional file\n')
    const previousSourceFiles = documentModels.sourceFiles
    const registeredMarkdown = '# Registered source\n\nTranslate this current paragraph.\n'
    try {
      await writeFile(join(fixture.outputDir, 'registered.md'), registeredMarkdown, 'utf8')
      documentModels.sourceFiles = () => ['registered.md', 'block_list.json', 'layout.json']
      const manager = new MarkdownTranslationPlanManager(fixture.repository)
      const opened = await manager.open(fixture.task.id, fixture.jobId)
      expect(opened.sourceHash).toBe(createHash('sha256').update(registeredMarkdown).digest('hex'))
      const work = await manager.listWork(fixture.task.id, fixture.jobId)
      const requests = await Promise.all(work.items.map(item => readFile(absolutePath(fixture.outputDir, item.requestPath), 'utf8')))
      expect(requests.join('\n')).toContain('Registered source')
      expect(requests.join('\n')).not.toContain('Stale conventional file')
    } finally {
      documentModels.sourceFiles = previousSourceFiles
      closeFixture(fixture)
    }
  })

  it('keeps references and protected blocks complete and repairs old false failures on reopen', async () => {
    const fixture = await createFixture('```js\nconst x = 1\n```\n\n# References\n\n[1] Smith. A paper, 2020.\n')
    try {
      const manager = new MarkdownTranslationPlanManager(fixture.repository)
      const opened = await manager.open(fixture.task.id, fixture.jobId)
      expect(opened.completed).toBe(opened.total)
      expect(opened.failed).toBe(0)
      expect((await manager.listWork(fixture.task.id, fixture.jobId)).items.every((unit) => unit.status === 'completed')).toBe(true)
      const metadataPath = absolutePath(fixture.outputDir, `.translation/${fixture.jobId}/plan.json`)
      const metadata = await readJson<PlanMetadata>(metadataPath)
      metadata.units.forEach((unit) => { unit.status = 'failed' })
      await writeFile(metadataPath, JSON.stringify(metadata), 'utf8')
      fixture.database.connection.prepare("UPDATE translation_blocks SET status='failed',translated_markdown=NULL,error='Core utility operation failed' WHERE job_id=?").run(fixture.jobId)
      await expect(manager.open(fixture.task.id, fixture.jobId)).resolves.toMatchObject({ completed: opened.total, failed: 0 })
      expect(fixture.repository.listTranslationBlocks(fixture.task.id, fixture.jobId).every((block) => block.status === 'completed')).toBe(true)
      await expect(manager.finalize(fixture.task.id, fixture.jobId)).resolves.toMatchObject({ status: 'succeeded' })
      const translated = await readFile(join(fixture.outputDir, 'full.zh-CN.md'), 'utf8')
      expect(translated).toContain('Smith. A paper')
      expect(translated).toContain('const x = 1')
    } finally {
      closeFixture(fixture)
    }
  })

  it('keeps descriptors metadata-only and stores request bodies on disk', async () => {
    const fixture = await createFixture('# Hello\n\nUse `KEEP` and **world**\n')
    try {
      const manager = new MarkdownTranslationPlanManager(fixture.repository)
      const opened = await manager.open(fixture.task.id, fixture.jobId)
      const work = await manager.listWork(fixture.task.id, fixture.jobId)
      expect(opened.reused).toBe(false)
      expect(work.items.length).toBeGreaterThan(0)

      const descriptor = work.items.find((item) => item.kind === 'plain')!
      expect(descriptor).toBeDefined()
      expect(descriptor).not.toHaveProperty('sourceMarkdown')
      expect(descriptor).not.toHaveProperty('segments')
      expect(JSON.stringify(descriptor)).not.toContain('Hello')
      expect(descriptor.requestPath).toMatch(/^\.translation\/[0-9a-f-]+\/requests\/[0-9a-f-]+\.json$/iu)

      const request = await readJson<PlainTranslationRequest>(absolutePath(fixture.outputDir, descriptor.requestPath))
      expect(request.segments.length).toBeGreaterThan(0)
      expect(request.segments.some((segment: { text: string }) => segment.text.includes('KEEP'))).toBe(false)
      const planText = await readFile(absolutePath(fixture.outputDir, `.translation/${fixture.jobId}/plan.json`), 'utf8')
      expect(planText).not.toContain('Hello')
      expect(planText).not.toContain('world')
    } finally {
      closeFixture(fixture)
    }
  })

  it('applies a response and a fresh manager resumes the completed unit', async () => {
    const fixture = await createFixture('# Hello\n')
    try {
      const manager = new MarkdownTranslationPlanManager(fixture.repository)
      await manager.open(fixture.task.id, fixture.jobId)
      const firstWork = await manager.listWork(fixture.task.id, fixture.jobId)
      const descriptor = firstWork.items[0]!
      const request = await readJson<PlainTranslationRequest>(absolutePath(fixture.outputDir, descriptor.requestPath))
      const response = {
        protocol: 'copilotix-translation-plain-v1',
        unitId: request.unitId,
        sourceHash: request.sourceHash,
        translations: request.segments.map((segment: { id: string }) => ({ id: segment.id, text: '你好' }))
      }
      await writeFile(absolutePath(fixture.outputDir, descriptor.responsePath), `${JSON.stringify(response)}\n`, 'utf8')

      await expect(manager.apply(fixture.task.id, fixture.jobId, descriptor.unitId, descriptor.responsePath, 'qwen', 'fixture'))
        .resolves.toMatchObject({ unitId: descriptor.unitId, status: 'completed' })

      const resumed = new MarkdownTranslationPlanManager(fixture.repository)
      await expect(resumed.open(fixture.task.id, fixture.jobId)).resolves.toMatchObject({ reused: true, completed: 1, failed: 0 })
      const resumedWork = await resumed.listWork(fixture.task.id, fixture.jobId)
      expect(resumedWork.items[0]).toMatchObject({ unitId: descriptor.unitId, status: 'completed' })
      expect(await readFile(absolutePath(fixture.outputDir, descriptor.resultPath), 'utf8')).toContain('你好')
    } finally {
      closeFixture(fixture)
    }
  })

  it('round-trips table rowspan, colspan, and an empty cell', async () => {
    const fixture = await createFixture(
      '<table><tbody><tr><th rowspan="2">Head</th><td colspan="2">Value</td></tr><tr><td></td><td>Other</td></tr></tbody></table>\n'
    )
    try {
      const manager = new MarkdownTranslationPlanManager(fixture.repository)
      await manager.open(fixture.task.id, fixture.jobId)
      const descriptor = (await manager.listWork(fixture.task.id, fixture.jobId)).items[0]!
      expect(descriptor.kind).toBe('table')
      const request = await readJson<TableTranslationRequest>(absolutePath(fixture.outputDir, descriptor.requestPath))
      const cells = request.tables[0]!.rows.flat()
      expect(cells).toEqual(expect.arrayContaining([
        expect.objectContaining({ tag: 'th', row: 0, column: 0, rowspan: 2, colspan: 1 }),
        expect.objectContaining({ tag: 'td', row: 0, column: 1, rowspan: 1, colspan: 2 }),
        expect.objectContaining({ tag: 'td', row: 1, column: 1, segments: [] })
      ]))
      const response = {
        protocol: 'copilotix-table-translation-v2',
        translations: flattenSegments(request).map((segment) => ({ id: segment.id, text: `译:${segment.text}` }))
      }
      await writeFile(absolutePath(fixture.outputDir, descriptor.responsePath), `${JSON.stringify(response)}\n`, 'utf8')
      await expect(manager.apply(fixture.task.id, fixture.jobId, descriptor.unitId, descriptor.responsePath, 'qwen', 'fixture'))
        .resolves.toMatchObject({ status: 'completed' })

      const result = await readFile(absolutePath(fixture.outputDir, descriptor.resultPath), 'utf8')
      expect(result).toContain('rowspan="2"')
      expect(result).toContain('colspan="2"')
      expect(result).toContain('<td></td>')
      expect(result).toContain('译:Head')
      expect(result).toContain('译:Value')
      expect(result).toContain('译:Other')
      await manager.finalize(fixture.task.id, fixture.jobId)
      const published = await readFile(join(fixture.outputDir, 'full.zh-CN.md'), 'utf8')
      expect(published).toContain('<table')
      expect(published).toContain('rowspan="2"')
      expect(published).toContain('colspan="2"')
      expect(published).toContain('译:Head')
      const manifest = await readJson<{ markdownFormat: string; blocks: { markdown: string }[] }>(join(fixture.outputDir, 'translation.manifest.json'))
      expect(manifest.markdownFormat).toBe('markdown-html-math-v1')
      expect(manifest.blocks[0]?.markdown).toContain('<table')
      expect(manifest.blocks[0]?.markdown).toBe(published.trimEnd())
    } finally {
      closeFixture(fixture)
    }
  })

  it('keeps failed units on same-attempt restart and resets them after manual retry', async () => {
    const fixture = await createFixture('# Retry me\n')
    try {
      const manager = new MarkdownTranslationPlanManager(fixture.repository)
      await manager.open(fixture.task.id, fixture.jobId)
      const descriptor = (await manager.listWork(fixture.task.id, fixture.jobId)).items[0]!
      await expect(manager.fail(fixture.task.id, fixture.jobId, descriptor.unitId, 'provider crashed'))
        .resolves.toMatchObject({ unitId: descriptor.unitId, status: 'failed' })

      const sameAttempt = new MarkdownTranslationPlanManager(fixture.repository)
      await expect(sameAttempt.open(fixture.task.id, fixture.jobId)).resolves.toMatchObject({ reused: true, failed: 1 })
      expect((await sameAttempt.listWork(fixture.task.id, fixture.jobId)).items[0]).toMatchObject({ status: 'failed' })

      fixture.database.connection.prepare('UPDATE jobs SET attempt=attempt+1 WHERE id=?').run(fixture.jobId)
      expect((await manager.listWork(fixture.task.id, fixture.jobId)).items[0]).toMatchObject({ status: 'pending' })
      expect(await readJson(absolutePath(fixture.outputDir, `.translation/${fixture.jobId}/plan.json`)))
        .toMatchObject({ attempt: 1, units: [expect.objectContaining({ unitId: descriptor.unitId, status: 'pending' })] })
      const restartedRetry = new MarkdownTranslationPlanManager(fixture.repository)
      await expect(restartedRetry.open(fixture.task.id, fixture.jobId)).resolves.toMatchObject({ failed: 0 })
      expect((await restartedRetry.listWork(fixture.task.id, fixture.jobId)).items[0]).toMatchObject({ status: 'pending' })
      // A failure produced by the new attempt must still survive another restart.
      await restartedRetry.fail(fixture.task.id, fixture.jobId, descriptor.unitId, 'new provider failure')
      const failedRetry = new MarkdownTranslationPlanManager(fixture.repository)
      await expect(failedRetry.open(fixture.task.id, fixture.jobId)).resolves.toMatchObject({ failed: 1 })
      // A source rewrite before the next manual retry rebuilds the plan; the unchanged failed unit is still retried.
      await writeFile(join(fixture.outputDir, 'full.md'), '# Retry me\n\nRepaired paragraph.\n', 'utf8')
      fixture.database.connection.prepare('UPDATE jobs SET attempt=attempt+1 WHERE id=?').run(fixture.jobId)
      const rebuilt = new MarkdownTranslationPlanManager(fixture.repository)
      await expect(rebuilt.open(fixture.task.id, fixture.jobId)).resolves.toMatchObject({ reused: false, failed: 0 })
      expect((await rebuilt.listWork(fixture.task.id, fixture.jobId)).items.map(item => item.status)).toEqual(['pending', 'pending'])
    } finally {
      closeFixture(fixture)
    }
  })

  it('writes the legacy cache key and dynamically splits UTF-8 translation batches', async () => {
    const fixture = await createFixture('# Hello\n')
    try {
      const commits: TranslationBatchCommit[] = []
      const commit = fixture.repository.commitTranslationBatch.bind(fixture.repository)
      fixture.repository.commitTranslationBatch = (input) => {
        commits.push(input)
        commit(input)
      }
      const manager = new MarkdownTranslationPlanManager(fixture.repository)
      await manager.open(fixture.task.id, fixture.jobId)
      const descriptor = (await manager.listWork(fixture.task.id, fixture.jobId)).items[0]!
      const request = await readJson<PlainTranslationRequest>(absolutePath(fixture.outputDir, descriptor.requestPath))
      await writeFile(absolutePath(fixture.outputDir, descriptor.responsePath), `${JSON.stringify({
        protocol: 'copilotix-translation-plain-v1',
        unitId: request.unitId,
        sourceHash: request.sourceHash,
        translations: request.segments.map((segment: { id: string }) => ({ id: segment.id, text: '你好' }))
      })}\n`, 'utf8')
      await manager.apply(fixture.task.id, fixture.jobId, descriptor.unitId, descriptor.responsePath, 'qwen', 'fixture')

      const legacyKey = createHash('sha256')
        .update(`${TRANSLATION_PIPELINE_VERSION}|qwen|fixture|zh-CN|${descriptor.sourceHash}`)
        .digest('hex')
      expect(commits[0]?.cacheEntries[0]?.cacheKey).toBe(legacyKey)
      expect(commits[0]?.cacheEntries[0]?.cacheKey).not.toContain(':')
      expect(commits[0]?.cacheEntries[0]?.translated)
        .toBe(await readFile(absolutePath(fixture.outputDir, descriptor.resultPath), 'utf8'))

      const internal = manager as unknown as {
        commitTranslationBatches(input: TranslationBatchCommit): Promise<void>
      }
      const dynamicStart = commits.length
      await internal.commitTranslationBatches({
        taskId: fixture.task.id,
        jobId: fixture.jobId,
        blocks: Array.from({ length: 40 }, (_, index) => ({
          blockId: `dynamic-block-${index}`,
          sourceHash: 'a'.repeat(64),
          sourceMarkdown: '界'.repeat(6_000),
          translatedMarkdown: null,
          provider: null,
          model: null,
          status: 'pending' as const,
          error: null
        })),
        cacheEntries: [],
        checkpoint: { totalBlocks: 40, completedBlocks: 0, failedBlocks: 0, failedBlockIds: [] }
      })
      const dynamicCommits = commits.slice(dynamicStart)
      expect(dynamicCommits.length).toBeGreaterThan(1)
      expect(dynamicCommits.every((batch) => batch.blocks.length <= 32 &&
        new TextEncoder().encode(JSON.stringify(batch)).byteLength <= 768 * 1024)).toBe(true)
    } finally {
      closeFixture(fixture)
    }
  })

  it('rejects a storage path outside the configured output root', async () => {
    const fixture = await createFixture('# Confined\n')
    try {
      const configuredRoot = join(fixture.root, 'configured-output')
      const manager = new MarkdownTranslationPlanManager(fixture.repository, new PathPolicy(), { outputRoot: configuredRoot })
      await expect(manager.open(fixture.task.id, fixture.jobId)).rejects.toThrow()
      await expect(readFile(join(configuredRoot, 'documents-v2', fixture.task.id, 'full.md'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      closeFixture(fixture)
    }
  })
})
