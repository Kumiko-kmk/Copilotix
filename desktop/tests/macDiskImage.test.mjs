import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createVerifiedDiskImage } from '../scripts/verify-macos.mjs'

const busy = 'hdiutil: create failed - Resource busy\n'
const failure = (stderr = busy, overrides = {}) => Object.assign(new Error('hdiutil'), { code: 1, stderr, ...overrides })

describe('macOS disk image creation', () => {
  let root, stage, dmg, sleep, warn
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'copilotix-dmg-'))
    stage = join(root, 'disk')
    await mkdir(stage)
    await writeFile(join(stage, 'sample'), 'source')
    await mkdir(join(root, 'artifacts'))
    dmg = join(root, 'artifacts', 'Copilotix.dmg')
    sleep = vi.fn()
    warn = vi.fn()
  })
  afterEach(async () => { await rm(root, { recursive: true, force: true }) })

  it('uses fresh names after a busy device and exposes only the verified image', async () => {
    const paths = []
    const execute = vi.fn(async (tool, args, options) => {
      expect(tool).toBe('hdiutil')
      const path = args.at(-1)
      expect(path).not.toBe(dmg)
      await expect(access(dmg)).rejects.toMatchObject({ code: 'ENOENT' })
      if (args[0] === 'create') {
        expect(args.slice(1, -1)).toEqual(['-srcfolder', stage, '-volname', 'Copilotix', '-format', 'ULMO'])
        expect(options.env.LC_ALL).toBe('C')
        paths.push(path)
        await writeFile(path, paths.length === 3 ? 'complete' : 'partial', { flag: 'wx' })
        if (paths.length < 3) throw failure()
      } else {
        expect(args).toEqual(['verify', paths[2]])
        expect(await readFile(path, 'utf8')).toBe('complete')
      }
    })
    await createVerifiedDiskImage(stage, dmg, { execute, sleep, warn })
    expect(execute).toHaveBeenCalledTimes(4)
    expect(new Set(paths).size).toBe(3)
    expect(sleep.mock.calls).toEqual([[1000], [4000]])
    expect(warn).toHaveBeenCalledTimes(2)
    expect(await readFile(dmg, 'utf8')).toBe('complete')
    expect((await readdir(root)).sort()).toEqual(['artifacts', 'disk'])
    expect(await readFile(join(stage, 'sample'), 'utf8')).toBe('source')
  })

  it.each([
    ['persistent contention', failure(), 3],
    ['no free space', failure('hdiutil: create failed - No space left on device'), 1],
    ['unrelated message', failure('other command: Resource busy'), 1],
    ['an extra diagnostic', failure('I/O error\n' + busy), 1],
    ['an interrupted process', failure(busy, { signal: 'SIGTERM' }), 1],
    ['a killed process', failure(busy, { killed: true }), 1],
    ['a missing executable', failure(busy, { code: 'ENOENT' }), 1]
  ])('fails closed on %s and cleans up partial files', async (_name, error, count) => {
    const execute = vi.fn(async (_tool, args) => {
      await writeFile(args.at(-1), 'partial')
      throw error
    })
    await expect(createVerifiedDiskImage(stage, dmg, { execute, sleep, warn })).rejects.toBe(error)
    expect(execute).toHaveBeenCalledTimes(count)
    expect(sleep).toHaveBeenCalledTimes(count - 1)
    expect(warn).toHaveBeenCalledTimes(count - 1)
    expect((await readdir(root)).sort()).toEqual(['artifacts', 'disk'])
    expect(await readdir(join(root, 'artifacts'))).toEqual([])
  })

  it('never retries failed verification, even with the same diagnostic', async () => {
    const error = failure()
    const execute = vi.fn(async (_tool, args) => {
      if (args[0] === 'verify') throw error
      await writeFile(args.at(-1), 'unverified')
    })
    await expect(createVerifiedDiskImage(stage, dmg, { execute, sleep, warn })).rejects.toBe(error)
    expect(execute).toHaveBeenCalledTimes(2)
    expect(sleep).not.toHaveBeenCalled()
    expect((await readdir(root)).sort()).toEqual(['artifacts', 'disk'])
    expect(await readdir(join(root, 'artifacts'))).toEqual([])
  })

  it('preserves existing artifacts even when the new image passes verification', async () => {
    await writeFile(dmg, 'original')
    const execute = vi.fn(async (_tool, args) => {
      if (args[0] === 'create') await writeFile(args.at(-1), 'replacement')
    })
    await expect(createVerifiedDiskImage(stage, dmg, { execute, sleep, warn })).rejects.toMatchObject({ code: 'EEXIST' })
    expect(execute).toHaveBeenCalledTimes(2)
    expect(sleep).not.toHaveBeenCalled()
    expect(await readFile(dmg, 'utf8')).toBe('original')
    expect((await readdir(root)).sort()).toEqual(['artifacts', 'disk'])
  })
})
