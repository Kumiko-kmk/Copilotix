import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, open, readFile, rename, rm } from 'node:fs/promises'
import { z } from 'zod'
import { PathPolicy } from '@platform/files/runtime/pathPolicy'
import { buildDocumentBase, DOCUMENT_MODEL_VERSION, FIGURE_LAYOUT_VERSION, MARKDOWN_MAPPING_ALGORITHM_VERSION } from '../core'
import { blockMappingSchema } from '../contract/blockSchemas'
import type { DocumentBase, DocumentModelDescriptor } from '../contract/documentModel'
const hash = (s: string): string => createHash('sha256').update(s).digest('hex')
const mappingFile = z.object({ mappings: z.array(blockMappingSchema).max(100_000) }).passthrough()
const policy = new PathPolicy()
export class DocumentModelStore {
  private pending = new Map<string, Promise<DocumentBase>>()
  private cache = new Map<string, DocumentBase>()
  private signatures = new Map<string, string>()
  private digests = new WeakMap<DocumentBase, string>()
  private weights = new Map<string, number>()
  sourceFiles?: (documentId: string, root: string) => [string, string, string]
  builds = 0
  ensureBase(documentId: string, root: string, files = this.sourceFiles?.(documentId, root) ?? ['full.md', 'block_list.json', 'layout.json']): Promise<DocumentBase> {
    const key = root + '\0' + documentId + JSON.stringify(files)
    const existing = this.pending.get(key)
    if (existing) return existing
    const run = this.ensure(documentId, root, files)
    this.pending.set(key, run)
    void run.finally(() => { if (this.pending.get(key) === run) this.pending.delete(key) }).catch(() => undefined)
    return run
  }
  private async inputs(root: string, files: string[]): Promise<[string, string, string]> {
    return Promise.all(files.map(async name => {
      if (!name) return ''
      try {
        const path = policy.resolveChild(root, name)
        const info = await lstat(path)
        if (!info.isFile() || info.isSymbolicLink() || info.size > 64 * 1024 * 1024) throw new Error('文档模型来源无效')
        return await readFile(path, 'utf8')
      } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''; throw error }
    })) as Promise<[string, string, string]>
  }
  private version(input: string[]): string { return hash(JSON.stringify([DOCUMENT_MODEL_VERSION, MARKDOWN_MAPPING_ALGORITHM_VERSION, ...input])) }
  private async signature(root: string, files: string[]): Promise<string> {
    const values = await Promise.all([...files, 'model/base.v1.json'].filter(Boolean).map(async name => {
      try {
        const info = await lstat(policy.resolveChild(root, name))
        return [name, info.size, info.mtimeMs, info.ctimeMs, info.ino]
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [name, null]
        throw error
      }
    }))
    return JSON.stringify(values)
  }
  private async ensure(documentId: string, root: string, files: string[]): Promise<DocumentBase> {
    const key = root + '\0' + documentId
    const cached = this.cache.get(key)
    if (cached && this.signatures.get(key) === await this.signature(root, files)) return cached
    const input = await this.inputs(root, files)
    const sourceVersion = this.version(input)
    const path = policy.resolveChild(root, 'model/base.v1.json')
    let base: DocumentBase | undefined, digest = '', bytes = 0
    try {
      const raw = JSON.parse(await readFile(path, 'utf8')) as { base: DocumentBase; digest: string }
      const encoded = JSON.stringify(raw.base)
      digest = hash(encoded)
      bytes = Buffer.byteLength(encoded)
      if (raw.digest === digest && raw.base.documentId === documentId && raw.base.sourceVersion === sourceVersion && raw.base.modelVersion === DOCUMENT_MODEL_VERSION && raw.base.figureLayoutVersion === FIGURE_LAYOUT_VERSION && Array.isArray(raw.base.content) && Array.isArray(raw.base.blocks) && typeof raw.base.markdown === 'string' && Array.isArray(raw.base.mappings)) base = raw.base
    } catch { /* Derived cache can always be rebuilt from durable source files. */ }
    if (!base) {
      const parsed: unknown = input[1] ? JSON.parse(input[1]) : { mappings: [] }
      const mappings = Array.isArray(parsed) ? z.array(blockMappingSchema).parse(parsed) : mappingFile.parse(parsed).mappings
      base = buildDocumentBase(documentId, sourceVersion, input[0], mappings, input[2] || '{}')
      this.builds++
      if (this.version(await this.inputs(root, files)) !== sourceVersion) throw new Error('文档来源已变化，请重新读取')
      await mkdir(policy.resolveChild(root, 'model'), { recursive: true })
      const encoded = JSON.stringify(base)
      digest = hash(encoded)
      bytes = Buffer.byteLength(encoded)
      const partial = policy.resolveChild(root, 'model/base.v1.' + randomUUID() + '.partial')
      try {
        const handle = await open(partial, 'wx')
        try { await handle.writeFile('{"digest":"' + digest + '","base":' + encoded + '}'); await handle.sync() } finally { await handle.close() }
        if (this.version(await this.inputs(root, files)) !== sourceVersion) throw new Error('文档来源已变化，请重新读取')
        await rename(partial, path)
      } finally { await rm(partial, { force: true }).catch(() => undefined) }
    }
    const after = await this.signature(root, files)
    if (this.version(await this.inputs(root, files)) !== sourceVersion || after !== await this.signature(root, files)) throw new Error('文档来源已变化，请重新读取')
    this.cache.delete(key); this.cache.set(key, base)
    this.signatures.set(key, after)
    this.digests.set(base, digest)
    this.weights.set(key, bytes)
    // Serialized bytes are a lower bound for the retained object graph.
    let weight = [...this.weights.values()].reduce((sum, n) => sum + n, 0)
    while (this.cache.size > 8 || (this.cache.size > 1 && weight > 16 * 1024 * 1024)) {
      const oldest = this.cache.keys().next().value!
      weight -= this.weights.get(oldest)!
      this.cache.delete(oldest); this.signatures.delete(oldest); this.weights.delete(oldest)
    }
    return base
  }
  async descriptor(documentId: string, root: string): Promise<DocumentModelDescriptor> {
    const base = await this.ensureBase(documentId, root)
    return { documentId, sourceVersion: base.sourceVersion, path: 'model/base.v1.json', digest: this.digests.get(base) ?? hash(JSON.stringify(base)) }
  }
}
export const documentModels = new DocumentModelStore()
