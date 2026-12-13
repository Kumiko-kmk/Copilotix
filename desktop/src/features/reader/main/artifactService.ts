import { readDocumentModel } from '@features/document/main'
import { buildDocumentBase, getSnapshot, MARKDOWN_MAPPING_ALGORITHM_VERSION, resolveDocumentEdits, resolveTranslations, readLegacyTranslations } from '@features/document/core'
import type { DocumentBase } from '@features/document/contract/documentModel'
import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { copyFile, lstat, mkdir, open, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { BlockMapping } from '@features/document/contract/blocks'
import type { DocumentPayload, CopilotixTask } from '@features/library/contract/documentTypes'
import type { TranslatedMarkdownBlock } from '@features/document/contract/translation'
import { normalizeMarkdown, isLocalMarkdownImage } from '@platform/markdown/core/standardMarkdown'
import type { PathPolicyPort } from '@platform/files/contract/pathPolicyPort'
import type { TaskComputePort } from '@features/library/contract/taskCompute'
import { BLOCK_MAPPING_VERSION } from '@features/parsing/core'
import { type EditableBlock, type MarkdownEditsFile, type ResolvedMarkdownEdits } from '@features/document/contract/markdownEdits'
import { readMarkdownEditsFile } from '@features/document/runtime'
import { projectFigureMarkdown, indexFigureMarkdown, type FigureMarkdownIndex, type FigureArtifact } from '../core/figureArtifacts'
import type { CacheDocumentFigureRequest, CacheDocumentFigureResult } from '../contract/readerSchemas'
import { figureGeometryKey, figureSourceRevision, readFigureArtifacts, storeFigureArtifact, writeDerivedFile } from './figureArtifactStore'
import type { TaskRepositoryCompat } from '@features/library/contract/taskRepository'

/** Filesystem-facing document/artifact operations kept out of command and runner orchestration. */
export class ArtifactService {
  private readonly figureWrites = new Map<string, Promise<CacheDocumentFigureResult>>()
  private readonly blockedFigureWrites = new Set<string>()
  // At most one verified base for a burst of crop requests. A fresh Utility
  // descriptor is still required for every read, including every PNG commit.
  private lastCropBase?: { root: string; digest: string; base: DocumentBase }
  private readonly cropIndexes = new Map<string, FigureMarkdownIndex>()
  private cropExpiry?: ReturnType<typeof setTimeout>
  constructor(
    private readonly repository: TaskRepositoryCompat,
    private readonly compute: TaskComputePort,
    private readonly pathPolicy: PathPolicyPort
  ) {}

  async getDocument(taskId: string): Promise<DocumentPayload> {
    const task = await this.requireTask(taskId)
    const [base, edits, storedTranslatedMarkdown] = await Promise.all([
      this.openBase(task),
      // An unreadable edit file must not block reading; saving then reports it.
      readMarkdownEditsFile(task.outputDir, task.id).catch(() => null),
      this.readOptional(join(task.outputDir, 'full.zh-CN.md'))
    ])
    const translatedBlocks = await this.loadTranslatedBlocks(task, base)
    // Durable blocks have priority over a stale or absent convenience projection.
    const translatedMarkdown = translatedBlocks?.length ? joinTranslatedMarkdownBlocks(translatedBlocks) : storedTranslatedMarkdown
    const modelDescriptor = this.compute.ensureDocumentModel ? { documentId: task.id, sourceVersion: base.sourceVersion, path: 'model/base.v1.json' as const, digest: sha256(JSON.stringify(base)) } : undefined
    const markdownEdits = edits ? resolveDocumentEdits(base.markdown, base.mappings, translatedBlocks, edits, base.content, sha256, base.sourceVersion) : null
    return {
      base, modelDescriptor,
      task,
      markdown: base.markdown,
      translatedMarkdown,
      translatedBlocks,
      layoutJson: base.layoutJson,
      mappings: base.mappings,
      markdownEdits,
      pdfUrl: `copilotix-asset://${task.id}/original.pdf`,
      assetBaseUrl: `copilotix-asset://${task.id}/`
    }
  }

  async resolveAsset(taskId: string, assetPath: string): Promise<string> {
    const task = await this.requireTask(taskId)
    return this.pathPolicy.resolveChild(task.outputDir, decodeURIComponent(assetPath.replace(/^\/+/, '')))
  }

  private async openBase(task: CopilotixTask): Promise<DocumentBase> {
    // Keep the legacy block-list upgrade before asking Utility for the descriptor.
    const mappings = await this.loadMappings(task)
    if (this.compute.ensureDocumentModel) return this.base(task, '', mappings)
    return this.base(task, await this.readOptional(join(task.outputDir, 'full.md')), mappings)
  }

  private async cropBase(task: CopilotixTask): Promise<DocumentBase> {
    if (!this.compute.ensureDocumentModel) return this.openBase(task)
    const descriptor = await this.compute.ensureDocumentModel(task.id)
    if (descriptor.documentId !== task.id) throw new Error('整图来源不匹配')
    const previous = this.lastCropBase
    const base = previous?.root === task.outputDir && previous.digest === descriptor.digest &&
        previous.base.documentId === task.id && previous.base.sourceVersion === descriptor.sourceVersion
      ? previous.base : await readDocumentModel(task.outputDir, descriptor, this.pathPolicy)
    if (this.cropExpiry) clearTimeout(this.cropExpiry)
    if (base !== previous?.base) this.cropIndexes.clear()
    this.lastCropBase = { root: task.outputDir, digest: descriptor.digest, base }
    this.cropExpiry = setTimeout(() => { this.lastCropBase = undefined; this.cropIndexes.clear() }, 5_000)
    this.cropExpiry.unref()
    return base
  }

  /** Main resolves paths and recomputes complete geometry; Renderer supplies only bounded PNG data. */
  async cacheFigure(request: CacheDocumentFigureRequest): Promise<CacheDocumentFigureResult> {
    if (this.blockedFigureWrites.has(request.documentId)) throw new Error('文献正在删除')
    const pending = (this.figureWrites.get(request.documentId) ?? Promise.resolve()).catch(() => undefined).then(async () => {
      const task = await this.requireTask(request.documentId)
      const base = await this.cropBase(task)
      const geometries = base.figures
      const geometry = geometries.find(g => g.id === request.figureId && g.status === 'complete')
      if (!geometry || figureGeometryKey(geometry) !== request.geometryKey) throw new Error('整图来源已变化或归属不确定')
      const revision = await figureSourceRevision(task.outputDir, task.sourceHash, base.layoutJson)
      const previous = await readFigureArtifacts(task.outputDir, revision, geometries)
      let artifact = previous.find(f => f.figureId === geometry.id)
      if (request.pngBytes) {
        if (request.sourceRevision !== revision) throw new Error('文献已更新，请重新生成整图')
        artifact = await storeFigureArtifact(task.outputDir, revision, geometry, request.pngBytes, previous)
      }
      if (artifact) {
        const saved = artifact
        const figures = [...previous.filter(f => f.figureId !== saved.figureId), saved]
        const blocks = await this.loadTranslatedBlocks(task, base)
        const translated = blocks?.length ? joinTranslatedMarkdownBlocks(blocks) : await this.readOptional(join(task.outputDir, 'full.zh-CN.md'))
        await this.publishFigureMarkdown(task, base.markdown, translated, figures)
      }
      return { imagePath: artifact?.imagePath ?? null, sourceRevision: revision }
    })
    this.figureWrites.set(request.documentId, pending)
    try { return await pending } finally {
      if (this.figureWrites.get(request.documentId) === pending) this.figureWrites.delete(request.documentId)
    }
  }

  async freezeFigureWrites(documentId: string): Promise<void> {
    this.blockedFigureWrites.add(documentId)
    await this.figureWrites.get(documentId)?.catch(() => undefined)
    if (this.lastCropBase?.base.documentId === documentId) {
      clearTimeout(this.cropExpiry)
      this.lastCropBase = undefined
      this.cropIndexes.clear()
    }
  }
  resumeFigureWrites(documentId: string): void { this.blockedFigureWrites.delete(documentId) }

  /** Re-project the derived figure Markdown after the source text changed. */
  async refreshFigureMarkdown(taskId: string): Promise<void> {
    const document = await this.getDocument(taskId)
    const revision = await figureSourceRevision(document.task.outputDir, document.task.sourceHash, document.layoutJson)
    const figures = await readFigureArtifacts(document.task.outputDir, revision, document.base!.figures)
    await this.publishFigureMarkdown(document.task, document.markdown, document.translatedMarkdown, figures)
  }

  private async publishFigureMarkdown(task: CopilotixTask, original: string, translated: string, figures: readonly FigureArtifact[]): Promise<void> {
    for (const [name, source] of [['full.figures.md', original], ['full.zh-CN.figures.md', translated]] as const) {
      if (!source) continue
      let index = this.cropIndexes.get(name)
      if (this.lastCropBase?.root === task.outputDir && index?.markdown !== source && source.length <= 2 * 1024 * 1024) {
        index = indexFigureMarkdown(source)
        this.cropIndexes.set(name, index)
      }
      const projected = projectFigureMarkdown(source, figures, index)
      const path = join(task.outputDir, name)
      if (await this.readOptional(path) !== projected) await writeDerivedFile(path, projected)
    }
  }

  private async figureProjection(task: CopilotixTask, markdown: string): Promise<string> {
    try {
      const layout = await this.readOptional(join(task.outputDir, 'layout.json'), '{}')
      const mappings = await this.loadMappings(task)
      const geometries = (await this.base(task, await this.readOptional(join(task.outputDir, 'full.md')), mappings, layout)).figures
      const revision = await figureSourceRevision(task.outputDir, task.sourceHash, layout)
      return projectFigureMarkdown(markdown, await readFigureArtifacts(task.outputDir, revision, geometries))
    } catch { return markdown }
  }

  async createResultZip(taskId: string, destination: string): Promise<void> {
    const task = await this.requireTask(taskId)
    await this.assertExportDestination(task, destination)
    const texts = await this.editedTexts(task)
    const original = await this.figureProjection(task, texts.original)
    const translated = await this.figureProjection(task, texts.translated)
    const images = new Set<string>()
    const normalize = (markdown: string): string => normalizeMarkdown(markdown, (url) => {
      if (!isLocalMarkdownImage(url)) return url
      const path = this.pathPolicy.resolveChild(task.outputDir, decodeURIComponent(url.split(/[?#]/u)[0]!).replace(/^\/+/, ''))
      images.add(path)
      return relative(task.outputDir, path).split(/[\\/]/u).map(encodeURIComponent).join('/')
    }).markdown
    // Validate everything before opening an archive stream; a formatting error
    // must not leave an unfinished stream or overwrite the previous export.
    const normalizedOriginal = original ? normalize(original) : ''
    const normalizedTranslated = translated ? normalize(translated) : ''
    await Promise.all([...images].map(async (path) => {
      if (!(await lstat(path)).isFile()) throw new Error(`图片资源不是普通文件：${basename(path)}`)
    }))
    const partial = `${destination}.partial-${randomUUID()}`
    try {
      const { default: archiver } = await import('archiver')
      await new Promise<void>((resolvePromise, reject) => {
        const output = createWriteStream(partial, { flags: 'wx' })
        const archive = archiver('zip', { zlib: { level: 9 } })
        let failure: Error | undefined
        output.on('close', () => failure ? reject(failure) : resolvePromise())
        const fail = (error: Error): void => { failure ??= error; archive.abort(); output.destroy() }
        output.on('error', fail)
        archive.on('error', fail)
        archive.on('warning', fail)
        archive.pipe(output)
        archive.directory(task.outputDir, false, (entry) => shouldIncludeResultZipEntry(entry.name) &&
          !['full.md', 'full.zh-CN.md'].includes(entry.name) ? entry : false)
        if (normalizedOriginal) archive.append(normalizedOriginal, { name: 'full.md' })
        if (normalizedTranslated) archive.append(normalizedTranslated, { name: 'full.zh-CN.md' })
        void archive.finalize().catch(fail)
      })
      await rename(partial, destination)
    } finally {
      await rm(partial, { force: true }).catch(() => undefined)
    }
  }

  /** Publish Markdown last, after all referenced local resources have been copied. */
  async exportMarkdown(taskId: string, kind: 'original-markdown' | 'translated-markdown', destination: string): Promise<void> {
    const task = await this.requireTask(taskId)
    await this.assertExportDestination(task, destination)
    const texts = await this.editedTexts(task)
    const source = kind === 'original-markdown' ? texts.original : texts.translated
    if (!source) throw new Error('没有可导出的 Markdown')
    const folder = `${basename(destination, extname(destination))}.assets-${randomUUID()}`
    const assetDir = join(dirname(destination), folder)
    const partialAssets = `${assetDir}.partial`
    const assets = new Map<string, string>()
    const normalized = normalizeMarkdown(await this.figureProjection(task, source), (url) => {
      if (!isLocalMarkdownImage(url)) return url
      const path = this.pathPolicy.resolveChild(task.outputDir, decodeURIComponent(url.split(/[?#]/u)[0]!).replace(/^\/+/, ''))
      let name = assets.get(path)
      if (!name) { name = `${assets.size + 1}-${basename(path)}`; assets.set(path, name) }
      return `${encodeURIComponent(folder)}/${encodeURIComponent(name)}`
    }).markdown
    let publishedAssets = false
    try {
      if (assets.size) {
        await mkdir(partialAssets)
        const copies = await Promise.allSettled([...assets].map(async ([sourcePath, name]) => {
          if (!(await lstat(sourcePath)).isFile()) throw new Error(`图片资源不是普通文件：${basename(sourcePath)}`)
          await copyFile(sourcePath, join(partialAssets, name))
        }))
        const failed = copies.find((result) => result.status === 'rejected')
        if (failed?.status === 'rejected') throw failed.reason
        await rename(partialAssets, assetDir)
        publishedAssets = true
      }
      await this.atomicWriteFile(destination, normalized)
    } catch (error) {
      if (publishedAssets) await rm(assetDir, { recursive: true, force: true }).catch(() => undefined)
      throw error
    } finally {
      await rm(partialAssets, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  private async assertExportDestination(task: CopilotixTask, destination: string): Promise<void> {
    const taskRoot = await realpath(task.outputDir)
    const target = resolve(await realpath(dirname(destination)), basename(destination))
    const fromTask = relative(taskRoot, target)
    if (!fromTask || (fromTask !== '..' && !fromTask.startsWith(`..${sep}`) && !isAbsolute(fromTask))) throw new Error('请将导出文件保存到文档库以外，避免覆盖原始数据')
    try {
      const info = await lstat(destination)
      if (!info.isFile() || info.isSymbolicLink()) throw new Error('导出目标必须是普通文件')
    } catch (error) {
      if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) throw error
    }
  }

  async atomicWriteFile(path: string, content: string): Promise<void> {
    const partialPath = `${path}.partial-${randomUUID()}`
    try {
      await mkdir(dirname(path), { recursive: true })
      await writeFile(partialPath, content, 'utf8')
      const handle = await open(partialPath, 'r+')
      try {
        await handle.sync()
      } finally {
        await handle.close()
      }
      await rename(partialPath, path)
    } finally {
      await rm(partialPath, { force: true }).catch(() => undefined)
    }
  }

  async loadMappings(task: CopilotixTask): Promise<BlockMapping[]> {
    const blockPath = join(task.outputDir, 'block_list.json')
    try {
      const value = JSON.parse(await readFile(blockPath, 'utf8')) as { version?: number; mappings?: BlockMapping[] }
      if (value.version === BLOCK_MAPPING_VERSION && Array.isArray(value.mappings)) return value.mappings
      await this.compute.rebuildMappings(task.id, task.outputDir)
      return readMappings(blockPath)
    } catch {
      try {
        await this.compute.rebuildMappings(task.id, task.outputDir)
        return readMappings(blockPath)
      } catch {
        return []
      }
    }
  }

  async loadTranslatedBlocks(task: CopilotixTask, existingBase?: DocumentBase): Promise<TranslatedMarkdownBlock[] | null> {
    try {
      const manifest: unknown = JSON.parse(await readFile(join(task.outputDir, 'translation.manifest.json'), 'utf8'))
      const base = existingBase ?? await this.openBase(task)
      return resolveTranslations(base, readLegacyTranslations(manifest, base, sha256), sha256)
    } catch { return null }
  }

  /** The edit layer after a change, without sending the paper's text again. */
  async resolvedEdits(taskId: string): Promise<ResolvedMarkdownEdits> {
    const task = await this.requireTask(taskId)
    const [markdown, translatedBlocks, mappings, edits] = await Promise.all([
      this.readOptional(join(task.outputDir, 'full.md')), this.loadTranslatedBlocks(task), this.loadMappings(task),
      readMarkdownEditsFile(task.outputDir, task.id)
    ])
    const base = await this.base(task, markdown, mappings)
    return resolveDocumentEdits(markdown, mappings, translatedBlocks, edits, base.content, sha256, base.sourceVersion)
  }

  private async base(task: CopilotixTask, markdown: string, mappings: BlockMapping[], layoutJson = '{}'): Promise<DocumentBase> {
    if (this.compute.ensureDocumentModel) return readDocumentModel(task.outputDir, await this.compute.ensureDocumentModel(task.id), this.pathPolicy)
    // Compatibility for embedded hosts without the model RPC. Production always uses Utility.
    const [rawMappings, rawLayout] = await Promise.all([this.readOptional(join(task.outputDir, 'block_list.json')), this.readOptional(join(task.outputDir, 'layout.json'))])
    return buildDocumentBase(task.id, sha256(JSON.stringify([1, MARKDOWN_MAPPING_ALGORITHM_VERSION, markdown, rawMappings, rawLayout])), markdown, mappings, rawLayout || layoutJson)
  }

  /** What the reader shows: the user's edits applied and deleted blocks left out. */
  private async editedTexts(task: CopilotixTask): Promise<{ original: string; translated: string }> {
    const [markdown, blocks, storedTranslated, mappings] = await Promise.all([
      this.readOptional(join(task.outputDir, 'full.md')), this.loadTranslatedBlocks(task),
      this.readOptional(join(task.outputDir, 'full.zh-CN.md')), this.loadMappings(task)
    ])
    const translated = blocks?.length ? joinTranslatedMarkdownBlocks(blocks) : storedTranslated
    // Exports refuse to drop the user's edits silently.
    const edits = await readMarkdownEditsFile(task.outputDir, task.id)
    const model = await this.base(task, markdown, mappings)
    const snapshot = getSnapshot(model, translated, blocks, edits, sha256)
    return { original: snapshot.originalText, translated: snapshot.translatedText }
  }

  /** True when a translated block's source no longer matches the current original (e.g. after a text-layer repair). */
  async hasStaleTranslation(taskId: string): Promise<boolean> {
    const blocks = await this.loadTranslatedBlocks(await this.requireTask(taskId))
    return Boolean(blocks?.some((block) => block.sourceChanged))
  }

  async readOptional(path: string, fallback = ''): Promise<string> {
    try {
      return await readFile(path, 'utf8')
    } catch {
      return fallback
    }
  }

  private async requireTask(taskId: string): Promise<CopilotixTask> {
    const task = await this.repository.getTask(taskId)
    if (!task) throw new Error('任务不存在')
    return task
  }
}

function readMappings(path: string): Promise<BlockMapping[]> {
  return readFile(path, 'utf8').then((value) => {
    const parsed = JSON.parse(value) as { mappings?: unknown }
    return Array.isArray(parsed.mappings) ? parsed.mappings as BlockMapping[] : []
  })
}

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex')

/**
 * The edit layer as the reader needs it. A translation is stale when it was made from different
 * original text: the manifest records each block's source hash, and a translated edit records the
 * original it was written against.
 */
export function resolveReaderEdits(markdown: string, mappings: BlockMapping[], translatedBlocks: readonly TranslatedMarkdownBlock[] | null, file: MarkdownEditsFile, aligned?: readonly EditableBlock[]): ResolvedMarkdownEdits {
  return resolveDocumentEdits(markdown, mappings, translatedBlocks, file, aligned, sha256)
}

function joinTranslatedMarkdownBlocks(blocks: readonly TranslatedMarkdownBlock[]): string {
  return `${blocks.map((block) => block.markdown.trimEnd()).join('\n\n')}\n`
}

/** Keep durable plan request/response internals out of user-exported archives. */
export function shouldIncludeResultZipEntry(name: string): boolean {
  const normalized = name.replace(/\\/g, '/').replace(/^\/+/, '')
  return !/^(?:\.translation(?:\/|$)|\.parsed\.partial-|\.copilotix-result\.zip(?:\.partial-|$))/iu.test(normalized) &&
    !/\.partial-[a-f0-9-]{36}(?:\/|$)/iu.test(normalized)
}
