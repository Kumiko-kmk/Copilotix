import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, posix, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'

// Use the index for exact case even on case-insensitive macOS/Windows volumes.
// Parse Markdown instead of matching text in examples, shell code and formulas.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const files = new Set(execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean))
const directories = new Set()
for (const path of files) {
  for (let dir = posix.dirname(path); dir !== '.'; dir = posix.dirname(dir)) directories.add(dir)
}
const processor = unified().use(remarkParse).use(remarkGfm)
const pages = new Map()
const problems = []
let checked = 0

function heading(node) {
  return node.value ?? node.children?.map(heading).join('') ?? ''
}
function collect(node, page) {
  if (node.type === 'heading') {
    const base = heading(node).trim().toLowerCase().replace(/[^\p{Letter}\p{Mark}\p{Number}_ -]/gu, '').replaceAll(' ', '-')
    let slug = base
    for (let i = 1; page.anchors.has(slug); i++) slug = base + '-' + i
    page.anchors.add(slug)
  }
  if (['link', 'image', 'definition'].includes(node.type)) page.links.push(node)
  for (const child of node.children ?? []) collect(child, page)
}
for (const file of files) {
  if (!file.endsWith('.md')) continue
  const page = { anchors: new Set(), links: [] }
  collect(processor.parse(readFileSync(resolve(root, file), 'utf8')), page)
  pages.set(file, page)
}

function local(file, path) {
  const github = 'https://github.com/Kumiko-kmk/Copilotix/'
  const wiki = github + 'wiki/'
  if (path.startsWith(wiki)) return 'docs/wiki/' + (path.slice(wiki.length) || 'Home') + '.md'
  for (const prefix of [github + 'blob/master/', github + 'tree/master/', 'https://raw.githubusercontent.com/Kumiko-kmk/Copilotix/master/']) {
    if (path.startsWith(prefix)) return path.slice(prefix.length)
  }
  if (/^(?:[a-z][\w+.-]*:|\/\/)/iu.test(path)) return
  return path ? posix.join(posix.dirname(file), path) : file
}
for (const [file, page] of pages) {
  for (const link of page.links) {
    const [raw, fragment] = link.url.split('#')
    const path = local(file, decodeURIComponent(raw.split('?')[0]))?.replace(/\/+$/u, '')
    if (!path) continue
    const fail = reason => problems.push(file + ':' + link.position.start.line + ' ' + reason + ' ' + link.url)
    checked++
    if (!files.has(path) && !directories.has(path)) fail('missing target')
    else if (fragment && pages.has(path) && !pages.get(path).anchors.has(decodeURIComponent(fragment))) fail('missing heading')
    if (link.type === 'image' && !link.alt?.trim()) fail('missing image description')
  }
}
if (problems.length) {
  console.error(problems.join('\n'))
  process.exitCode = 1
} else console.log('Checked ' + checked + ' local references across ' + pages.size + ' Markdown files.')
