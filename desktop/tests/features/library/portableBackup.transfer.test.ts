import { createHash } from 'node:crypto'
import { PDFDocument } from 'pdf-lib'
import { PaperChatStore } from '../../../src/features/chat/utility/paperChatStore'
import { ReaderNoteStore } from '../../../src/features/reader/utility/readerNoteStore'
import { mkdir, mkdtemp, readFile, realpath, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { manageLibrary, verifyBackup } from '../../../src/features/library/utility/libraryMaintenance'
import { V2Database } from '../../../src/platform/database/utility/v2Database'

const archiveParent = process.env.COPILOTIX_TRANSFER_DIRECTORY
const direction = process.env.COPILOTIX_TRANSFER_PHASE
const id = '0efc5314-a01b-4a41-9e65-7144099f7c88'
const files = new Map([
  ['full.zh-CN.md', '# 译文\n跨平台样本。'],
  ['images/图 1.bin', 'synthetic image fixture']
])

const stamp = '2026-01-01T00:00:00.000Z'
const note = {
  id: 'ce74492d-48eb-450a-911d-71767e2d1c77', view: 'translated' as const,
  anchors: [{ blockKey: 'sample', startOffset: 0, endOffset: 3, quote: '跨平台', prefix: '', suffix: '样本。' }],
  body: '迁移笔记', createdAt: stamp, updatedAt: stamp
}
const turn = {
  id: '66496409-40dd-4770-b5ec-922c119932f0', createdAt: stamp, provider: 'deepseek' as const,
  model: 'deepseek-flash', question: '测试问题', answer: '已保存的回答', citations: {}, status: 'completed' as const
}
const session = { draft: '迁移后的问答草稿', pinned: [], selectedModel: null }

// CI runs the writer against the pre-port Windows revision and transfers its
// published backup to a separate Apple Silicon job. Neither job sees a user library.
describe.skipIf(!archiveParent)('Windows backup transfer', () => {
  it('transfers the files and reopens a database bound to the receiving host', async () => {
    expect(['export', 'restore']).toContain(direction)
    const exporting = direction === 'export'
    expect([process.platform, process.arch]).toEqual(exporting ? ['win32', 'x64'] : ['darwin', 'arm64'])
    const root = await mkdtemp(join(await realpath(tmpdir()), 'copilotix-transfer-'))
    const databasePath = join(root, 'library.sqlite3')
    const db = new V2Database(databasePath)
    try {
      if (exporting) {
        const source = join(root, '文献 目录', id)
        for (const [name, content] of files) {
          const dest = join(source, name)
          await mkdir(dirname(dest), { recursive: true })
          await writeFile(dest, content)
        }
        const pdf = await PDFDocument.create()
        pdf.addPage([200, 300])
        const bytes = await pdf.save()
        await writeFile(join(source, 'original.pdf'), bytes)
        const checksum = createHash('sha256').update(bytes).digest('hex')
        const notes = new ReaderNoteStore(() => source)
        const chat = new PaperChatStore(() => source)
        await notes.upsert(id, note)
        await chat.saveTurn(id, turn)
        await chat.saveSession(id, session)
        const now = new Date().toISOString()
        db.connection.prepare('INSERT INTO documents(id,original_filename,display_title,storage_path,source_checksum,translation_provider,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)')
          .run(id, '迁移 测试.pdf', '迁移样本', source, checksum, 'qwen', now, now)
        db.connection.prepare('INSERT INTO settings(key,value) VALUES(?,?)')
          .run('outputRoot', JSON.stringify(join(root, '文献 目录')))
        await mkdir(archiveParent!, { recursive: true })
        const backup = await manageLibrary(db, databasePath, { action: 'backup', path: archiveParent! })
        expect((await verifyBackup(backup.path!)).documents).toEqual([id])
      } else {
        const [backup, ...others] = await readdir(archiveParent!)
        expect(others).toHaveLength(0)
        expect(backup).toMatch(/^Copilotix-backup-/u)
        const result = await manageLibrary(db, databasePath, { action: 'restore', path: join(archiveParent!, backup!) })
        expect(result.restartRequired).toBe(true)
      }
    } finally {
      db.close()
      if (exporting) await rm(root, { recursive: true, force: true })
    }
    if (exporting) return
    const reopened = new V2Database(databasePath)
    try {
      const row = reopened.connection.prepare('SELECT display_title, storage_path, source_checksum FROM documents WHERE id=?').get(id)
      expect(row?.display_title).toBe('迁移样本')
      const outputRoot = JSON.parse(String(reopened.connection.prepare("SELECT value FROM settings WHERE key='outputRoot'").get()?.value)) as string
      const restoredDir = join(outputRoot, 'documents-v2', id)
      expect(dirname(outputRoot)).toBe(root)
      expect(row?.storage_path).toBe(restoredDir)
      for (const [name, content] of files) expect(await readFile(join(restoredDir, name), 'utf8')).toBe(content)
      const bytes = await readFile(join(restoredDir, 'original.pdf'))
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(row?.source_checksum)
      expect((await PDFDocument.load(bytes)).getPageCount()).toBe(1)
      const notes = new ReaderNoteStore(() => restoredDir)
      const chat = new PaperChatStore(() => restoredDir)
      expect((await notes.list(id)).notes).toEqual([note])
      expect((await chat.load(id)).turns).toEqual([turn])
      expect(await chat.session(id)).toEqual(session)
      expect(reopened.connection.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    } finally {
      reopened.close()
      await rm(root, { recursive: true, force: true })
    }
  })
})
