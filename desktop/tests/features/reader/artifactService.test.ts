import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BLOCK_MAPPING_VERSION } from '@features/parsing/core/blockMapping'
import type { TaskComputePort } from '@features/library/contract/taskCompute'
import { PathPolicy } from '@platform/files/runtime/pathPolicy'
import { ArtifactService, shouldIncludeResultZipEntry } from '../../../src/features/reader/main/artifactService'
import type { TaskRepositoryCompat } from '../../../src/features/library/contract/taskRepository'
import { alignMarkdownBlocks, MARKDOWN_MAPPING_ALGORITHM_VERSION } from '@features/document/core'
import { TABLE_TRANSLATION_PROTOCOL, TRANSLATION_PIPELINE_VERSION } from '../../../src/features/translation/contract/translationPlanProtocol'
import type { CopilotixTask } from '../../../src/features/library/contract/documentTypes'

describe('result archive filtering', () => {
  it('excludes only the root .translation tree, including dotfiles', () => {
    expect(shouldIncludeResultZipEntry('.translation')).toBe(false)
    expect(shouldIncludeResultZipEntry('.translation/plan.json')).toBe(false)
    expect(shouldIncludeResultZipEntry('.translation/job/responses/.hidden.json')).toBe(false)
    expect(shouldIncludeResultZipEntry('.translationary/notes.md')).toBe(true)
    expect(shouldIncludeResultZipEntry('nested/.translation/notes.md')).toBe(true)
    expect(shouldIncludeResultZipEntry('.gitignore')).toBe(true)
    expect(shouldIncludeResultZipEntry('.copilotix-result.zip.partial-job')).toBe(false)
    expect(shouldIncludeResultZipEntry('.parsed.partial-job\\result-0.zip')).toBe(false)
    expect(shouldIncludeResultZipEntry('images/figures/panel.png.partial-' + 'a'.repeat(36))).toBe(false)
    expect(shouldIncludeResultZipEntry('images/partial-legend.png')).toBe(true)
  })
})

describe('reader translation artifact recovery', () => {
  it('rebuilds Chinese Markdown from the task-bound manifest when the summary file is missing or stale', async () => {
    const outputDir = await mkdtemp(join(tmpdir(), 'copilotix-reader-translation-'))
    const task = {
      id: '11111111-1111-4111-8111-111111111111',
      originalName: 'paper.pdf',
      title: null,
      name: 'paper.pdf',
      sourcePath: join(outputDir, 'original.pdf'),
      sourceHash: 'source-hash',
      outputDir,
      status: 'completed',
      progress: 100,
      translationProvider: 'qwen',
      remoteBatchId: 'batch',
      remoteDataId: 'remote',
      remoteResultUrl: null,
      error: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z'
    } satisfies CopilotixTask
    const repository = { getTask: async (id: string) => id === task.id ? task : null } as unknown as TaskRepositoryCompat
    const compute = { rebuildMappings: async () => { throw new Error('not needed') } } as unknown as TaskComputePort
    const service = new ArtifactService(repository, compute, new PathPolicy())
    try {
      await writeFile(join(outputDir, 'translation.manifest.json'), JSON.stringify({
        version: 2,
        taskId: task.id,
        translationPipelineVersion: TRANSLATION_PIPELINE_VERSION,
        tableTranslationProtocol: TABLE_TRANSLATION_PROTOCOL,
        mappingAlgorithmVersion: MARKDOWN_MAPPING_ALGORITHM_VERSION,
        blockMappingVersion: BLOCK_MAPPING_VERSION,
        preferredProvider: 'codex',
        blocks: [
          { sourceIndex: 0, markdown: '# 正确标题', mappingIds: [], provider: 'codex', status: 'completed' },
          { sourceIndex: 1, markdown: '正确正文', mappingIds: [], provider: 'deepseek', status: 'completed' }
        ]
      }), 'utf8')

      const document = await service.getDocument(task.id)
      expect(document).toMatchObject({ translatedMarkdown: '# 正确标题\n\n正确正文\n' })
      // Only blocks translated by a provider other than the preferred one carry a fallback mark.
      expect(document.translatedBlocks?.map(block => block.fallbackProvider)).toEqual([undefined, 'deepseek'])
      // A source block that changed after translation (e.g. a text-layer repair) is flagged; unchanged ones are not.
      await writeFile(join(outputDir, 'full.md'), '# Title\n\nRepaired body\n', 'utf8')
      await writeFile(join(outputDir, 'block_list.json'), JSON.stringify({ version: BLOCK_MAPPING_VERSION, mappings: [] }), 'utf8')
      const [title] = alignMarkdownBlocks('# Title\n\nRepaired body\n', [])
      const manifest = JSON.parse(await readFile(join(outputDir, 'translation.manifest.json'), 'utf8'))
      manifest.blocks[0].sourceHash = createHash('sha256').update(title!.markdown).digest('hex')
      manifest.blocks[1].sourceHash = createHash('sha256').update('d h f ld body').digest('hex')
      await writeFile(join(outputDir, 'translation.manifest.json'), JSON.stringify(manifest), 'utf8')
      expect((await service.getDocument(task.id)).translatedBlocks?.map(block => block.sourceChanged)).toEqual([undefined, true])
      await expect(service.hasStaleTranslation(task.id)).resolves.toBe(true)
      await writeFile(join(outputDir, 'full.zh-CN.md'), '# 其他论文的陈旧内容\n', 'utf8')
      await expect(service.getDocument(task.id)).resolves.toMatchObject({
        translatedMarkdown: '# 正确标题\n\n正确正文\n'
      })
    } finally {
      await rm(outputDir, { recursive: true, force: true })
    }
  })
})
