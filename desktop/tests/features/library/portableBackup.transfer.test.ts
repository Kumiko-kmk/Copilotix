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
  ['original.pdf', '%PDF-1.4\n% portable fixture\n%%EOF'],
  ['full.zh-CN.md', '# 译文\n跨平台样本。'],
  ['notes/notes.v1.json', '{"version":1,"notes":[]}'],
  ['chat/session.json', '{"draft":"迁移后的问答草稿"}'],
  ['images/图 1.bin', 'synthetic image fixture']
])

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
        const now = new Date().toISOString()
        db.connection.prepare('INSERT INTO documents(id,original_filename,display_title,storage_path,source_checksum,translation_provider,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)')
          .run(id, '迁移 测试.pdf', '迁移样本', source, 'fixture', 'qwen', now, now)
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
      const row = reopened.connection.prepare('SELECT display_title, storage_path FROM documents WHERE id=?').get(id)
      expect(row?.display_title).toBe('迁移样本')
      const outputRoot = JSON.parse(String(reopened.connection.prepare("SELECT value FROM settings WHERE key='outputRoot'").get()?.value)) as string
      const restoredDir = join(outputRoot, 'documents-v2', id)
      expect(dirname(outputRoot)).toBe(root)
      expect(row?.storage_path).toBe(restoredDir)
      for (const [name, content] of files) expect(await readFile(join(restoredDir, name), 'utf8')).toBe(content)
      expect(reopened.connection.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    } finally {
      reopened.close()
      await rm(root, { recursive: true, force: true })
    }
  })
})
