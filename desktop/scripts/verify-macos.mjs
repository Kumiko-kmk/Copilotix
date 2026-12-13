import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { access, link, mkdir, mkdtemp, readFile, readdir, rm, rmdir, symlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { verifyDesktopFuses } from './electron-fuses.mjs'
import { PACKAGED_SMOKE_ARG, validatePackagedSmokeOutput } from '../src/app/contract/packagedSmoke.mjs'

const run = promisify(execFile)
const executable = app => join(app, 'Contents/MacOS/Copilotix')

async function verifyApp(app) {
  await run('codesign', ['--verify', '--deep', '--strict', app])
  const signature = await run('codesign', ['-dv', '--verbose=4', app])
  if (!signature.stderr.includes('Signature=adhoc')) throw new Error('Expected an ad-hoc application signature')
  await run('lipo', [executable(app), '-verify_arch', 'arm64'])
  await verifyDesktopFuses(app)
  const resources = join(app, 'Contents/Resources')
  const unpacked = join(resources, 'app.asar.unpacked')
  await access(join(unpacked, 'out/utility/index.js'))
  await access(join(unpacked, 'node_modules/@napi-rs/keyring/index.js'))
  const katex = createRequire(join(unpacked, 'out/utility/index.js'))('katex')
  if (!katex.renderToString('x^2').includes('katex-mathml')) throw new Error('Packaged math renderer is missing')
  await access(join(resources, 'tutorial/Attention Is All You Need.pdf'))
  await access(join(resources, 'licenses/THIRD_PARTY_LICENSES.txt'))
  const native = join(unpacked, 'node_modules/@napi-rs/keyring-darwin-arm64')
  const addon = (await readdir(native)).find(file => file.endsWith('.node'))
  if (!addon) throw new Error('Missing packaged macOS Keychain addon')
  await run('lipo', [join(native, addon), '-verify_arch', 'arm64'])
  return join(native, addon)
}

// Only image creation can recover from this specific diskimages-helper failure.
// Start with a new path each time: hdiutil can leave a partial image after EBUSY.
export async function createVerifiedDiskImage(stage, dmg, { execute = run, sleep = delay, warn = console.warn } = {}) {
  const scratch = await mkdtemp(join(dirname(stage), '.image-'))
  const backoff = [1000, 4000]
  try {
    for (let attempt = 0; ; attempt++) {
      const candidate = join(scratch, String(attempt) + '.dmg')
      try {
        await execute('hdiutil', ['create', '-srcfolder', stage, '-volname', 'Copilotix', '-format', 'ULMO', candidate], {
          env: { ...process.env, LC_ALL: 'C' }
        })
      } catch (error) {
        const busy = /^hdiutil: create failed - Resource busy$/i.test(String(error?.stderr).trim())
        if (!busy || error.killed || error.signal || !Number.isInteger(error.code) || error.code <= 0 || attempt >= backoff.length) throw error
        warn('hdiutil create reported Resource busy. Next attempt in ' + backoff[attempt] + ' ms.')
        await sleep(backoff[attempt])
        continue
      }
      // Expose only the verified bytes. Both paths are inside the same build
      // directory and link fails if another file already owns the final name.
      await execute('hdiutil', ['verify', candidate])
      await link(candidate, dmg)
      return
    }
  } finally {
    // Image creation only. Read-only mounts live elsewhere and are never traversed.
    await rm(scratch, { recursive: true, force: true, maxRetries: 3 })
  }
}

async function detachImage(mount) {
  const retryDelays = [250, 500, 1000, 2000, 4000]
  for (let attempt = 0; ; attempt++) {
    try {
      await run('hdiutil', ['detach', mount], { timeout: 15_000 })
      return
    } catch (error) {
      if (attempt >= retryDelays.length || !/resource busy/i.test(String(error.stderr))) throw error
      await delay(retryDelays[attempt])
    }
  }
}

async function verifyWindow(app, temp, output) {
  const profile = join(temp, 'profile')
  await mkdir(profile)
  const child = spawn(executable(app), ['--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0'], {
    env: { ...process.env, NODE_ENV: 'test', COPILOTIX_E2E_USER_DATA: profile },
    stdio: ['ignore', 'inherit', 'inherit']
  })
  let launchError
  const stopped = once(child, 'exit').then(() => true, error => {
    launchError = error
    return true
  })
  const errors = []
  let socket
  let captured = false
  try {
    const deadline = Date.now() + 60_000
    let target
    while (Date.now() < deadline && child.exitCode === null && child.signalCode === null && !launchError) {
      try {
        const port = Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0])
        if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid CDP port')
        const targets = await (await fetch('http://127.0.0.1:' + port + '/json/list', {signal: AbortSignal.timeout(2000)})).json()
        target = targets.find(page => page.type === 'page' && page.url.startsWith('file:'))
        if (target) break
      } catch (error) { if (Date.now() >= deadline) throw error }
      await delay(250)
    }
    if (!target) throw launchError ?? new Error('Packaged renderer did not start')
    socket = new WebSocket(target.webSocketDebuggerUrl)
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true })
      socket.addEventListener('error', reject, { once: true })
    })
    let id = 0
    async function send(method, params) {
      const request = ++id
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          socket.removeEventListener('message', receive)
          reject(new Error(method + ' timed out'))
        }, 5000)
        const receive = event => {
          const message = JSON.parse(event.data)
          if (message.id !== request) return
          clearTimeout(timer)
          socket.removeEventListener('message', receive)
          if (message.error) reject(new Error(message.error.message))
          else resolve(message.result)
        }
        socket.addEventListener('message', receive)
        socket.send(JSON.stringify({ id: request, method, params }))
      })
    }
    while (Date.now() < deadline) {
      const result = await send('Runtime.evaluate', {
        expression: "Boolean(document.querySelector('.tutorial-page')?.checkVisibility() && typeof window.copilotix?.getSettings === 'function')",
        returnByValue: true
      })
      if (result.result.value) {
        const image = await send('Page.captureScreenshot', { format: 'png' })
        await writeFile(join(output, 'packaged-home.png'), Buffer.from(image.data, 'base64'))
        captured = true
        break
      }
      await delay(250)
    }
    if (!captured) throw new Error('Packaged tutorial or preload bridge did not initialize')
  } catch (error) {
    errors.push(error)
  }
  try {
    socket?.close()
    if (child.exitCode === null && child.signalCode === null) child.kill()
    if (!(await Promise.race([stopped, delay(5000, false, { ref: false })]))) {
      child.kill('SIGKILL')
      if (!(await Promise.race([stopped, delay(5000, false, { ref: false })]))) {
        errors.push(new Error('Packaged GUI process did not exit after termination'))
      }
    }
  } catch (error) {
    errors.push(error)
  }
  if (errors.length === 1) throw errors[0]
  if (errors.length) throw new AggregateError(errors, 'Packaged application check and cleanup failed')
}

export async function verifyMacDistribution(output, manifest) {
  // Run the copied application under the physical build directory. A
  // /var/folders alias can prevent macOS from issuing its sandbox extension.
  const temp = await mkdtemp(join(output, '.verify-'))
  try {
    await exerciseDistribution(output, manifest, temp)
  } finally {
    // Never recurse into a live or partially detached disk image.
    for (const name of ['disk', 'profile', 'Copilotix.app']) {
      await rm(join(temp, name), { recursive: true, force: true, maxRetries: 3 })
    }
    await rmdir(join(temp, 'mounted')).catch(() => undefined)
    await rmdir(temp).catch(() => undefined)
  }
}

async function exerciseDistribution(output, manifest, temp) {
  const appName = 'Copilotix.app'
  const app = join(output, 'mac-arm64', appName)
  const transport = join(output, 'artifacts')
  await mkdir(transport)
  await verifyApp(app)
  const name = 'Copilotix-' + manifest.version + '-macOS-arm64'
  const archive = join(transport, name + '.app.zip')
  const dmg = join(transport, name + '.dmg')
  await run('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', '--zlibCompressionLevel', '9', app, archive])
  const stage = join(temp, 'disk')
  await mkdir(stage)
  await run('ditto', ['-x', '-k', archive, stage])
  await symlink('/Applications', join(stage, 'Applications'))
  await createVerifiedDiskImage(stage, dmg)
  const mount = join(temp, 'mounted')
  await mkdir(mount)
  await run('hdiutil', ['attach', '-readonly', '-nobrowse', '-mountpoint', mount, dmg])
  const installed = join(temp, appName)
  let imageError
  try {
    const mounted = join(mount, appName)
    await verifyApp(mounted)
    // Never load native modules or launch Electron from the read-only image.
    // The verifier can keep a loaded .node mapped until it exits.
    await run('ditto', [mounted, installed])
  } catch (error) {
    imageError = error
  }
  try {
    await detachImage(mount)
  } catch (error) {
    if (imageError) throw new AggregateError([imageError, error], 'DMG verification and detach both failed')
    throw error
  }
  if (imageError) throw imageError

  // Exercise the actual contents copied from the image, like a user installation.
  const nativeAddon = await verifyApp(installed)
  createRequire(import.meta.url)(nativeAddon)
  const result = await run(executable(installed), [PACKAGED_SMOKE_ARG], { timeout: 60_000 })
  if (!validatePackagedSmokeOutput(result, { appVersion: manifest.version, electronVersion: manifest.devDependencies.electron })) {
    throw new Error('Packaged smoke failed: ' + JSON.stringify(result))
  }
  // Normal startup accesses Documents and Keychain; use only a disposable runner.
  if (process.env.GITHUB_ACTIONS === 'true' && process.env.RUNNER_ENVIRONMENT === 'github-hosted') {
    await verifyWindow(installed, temp, transport)
  } else {
    console.log('Packaged GUI verification requires the disposable GitHub-hosted macOS runner.')
  }
  const checksums = await run('shasum', ['-a', '256', name + '.app.zip', name + '.dmg'], { cwd: transport })
  await writeFile(join(transport, 'SHA256SUMS.txt'), checksums.stdout)
  console.log(transport)
}
