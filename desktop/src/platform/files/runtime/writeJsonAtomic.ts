import { randomUUID } from 'node:crypto'
import { mkdir, open, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

export async function writeJsonAtomic(target: string, value: unknown): Promise<void> {
  const partial = `${target}.partial-${randomUUID()}`
  try {
    await mkdir(dirname(target), { recursive: true })
    await writeFile(partial, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
    const handle = await open(partial, 'r+')
    try {
      await handle.sync()
    } finally {
      await handle.close()
    }
    await rename(partial, target)
  } finally {
    await rm(partial, { force: true }).catch(() => undefined)
  }
}
