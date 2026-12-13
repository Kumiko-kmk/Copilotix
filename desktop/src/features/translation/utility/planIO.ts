import { randomUUID } from 'node:crypto'
import { mkdir, open, rename, rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import { syncDirectory } from './planModel'

/** Sync every file before the atomic rename. A caller preparing a batch drains
 * its directory syncs once, before publishing a checkpoint or touching SQLite. */
export async function atomicWrite(path: string, content: string, directories?: Set<string>): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const temporary = `${path}.partial-${randomUUID()}`
  try {
    const handle = await open(temporary, 'wx')
    try { await handle.writeFile(content, 'utf8'); await handle.sync() } finally { await handle.close() }
    await rename(temporary, path)
    if (directories) directories.add(dirname(path))
    else await syncDirectory(dirname(path))
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined)
    throw error
  }
}

/** Only independent files of a single plan are prepared in parallel. The
 * SQLite checkpoint and plan.json are written by the caller after this barrier. */
export async function prepareUnits<T>(units: readonly T[], write: (unit: T, index: number) => Promise<void>): Promise<void> {
  let next = 0
  let failed: { error: unknown } | undefined
  async function worker(): Promise<void> {
    while (!failed && next < units.length) {
      const index = next++
      try { await write(units[index]!, index) }
      catch (error) { failed ??= { error } }
    }
  }
  // Drain writers even on error so a retry cannot race the previous attempt.
  await Promise.all(Array.from({ length: Math.min(8, units.length) }, worker))
  if (failed) throw failed.error
}
