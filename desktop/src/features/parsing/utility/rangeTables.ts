import { isDeepStrictEqual } from 'node:util'

interface Source {
  blocks: unknown[]
  entries: Record<string, unknown>[]
}

interface Variant { left: string; right: string; onRight: boolean }
interface Table { html: string; image: string }

// A VLM may omit the TeX command marker on named functions in a table.
// Only compare operator notation inside <eq> and immediately before an
// argument or a subscript. Never change any source in the published file.
function comparison(html: string): string {
  return html.replace(/<eq>([^<>]{1,4096})<\/eq>/gu, (_, formula: string) =>
    '<eq>' + formula.replace(/(^|[ (=[,+*/-])\\?(log|ln|exp|sin|cos|tan|arcsin|arccos|arctan)(?=[(_])/gu, '$1\\$2') + '</eq>')
}

function tables(source: Source) {
  const blocks = structuredClone(source.blocks)
  const found: Table[] = []
  function visit(value: unknown): void {
    if (!value || typeof value !== 'object') return
    const node = value as Record<string, unknown>
    if (node.type === 'table' && typeof node.html === 'string' && typeof node.image_path === 'string' &&
        node.html.startsWith('<table>') && node.html.endsWith('</table>')) {
      found.push({ html: node.html, image: node.image_path })
      node.html = comparison(node.html)
    }
    for (const child of Object.values(node)) visit(child)
  }
  visit(blocks)
  return { blocks, found }
}

function verifiedBody(source: Source, table: Table): string {
  const body = table.html.replaceAll('<eq>', ' $').replaceAll('</eq>', '$ ')
  const matches = source.entries.filter(e => e.type === 'table' && e.img_path === 'images/' + table.image)
  if (matches.length !== 1 || matches[0]?.table_body !== body) throw new Error('Table source mismatch')
  return body
}

/** Image paths have already been canonicalized by page, occurrence and
 * SHA-256 of the exact bytes. Identical pixels alone never authorize a join. */
export function sharedTables(left: Source, right: Source, onRight: boolean): Variant[] {
  if (isDeepStrictEqual(left.blocks, right.blocks)) return []
  const a = tables(left), b = tables(right)
  if (!isDeepStrictEqual(a.blocks, b.blocks) || a.found.length !== b.found.length) throw new Error('Different page content')
  return a.found.flatMap((table, index) => {
    const other = b.found[index]!
    if (table.html === other.html) return []
    if (table.image !== other.image || !/^[a-f0-9]{64}\.(?:jpg|png|jpeg|webp)$/u.test(table.image)) throw new Error('Different table images')
    return [{ left: verifiedBody(left, table), right: verifiedBody(right, other), onRight }]
  })
}

/** Compare the entire shared passage. If an operator variant is present,
 * cut before the first right-page table, never through one. This retains
 * the original Markdown of the same page as its layout and content list. */
export function sharedCut(left: string, right: string, variants: readonly Variant[]): [number, number] {
  const changes = variants.map(({ left: a, right: b, onRight }) => {
    const x = left.indexOf(a), y = right.indexOf(b)
    if (x < 0 || x !== left.lastIndexOf(a) || y < 0 || y !== right.lastIndexOf(b)) throw new Error('Unverified table position')
    return { x, y, endX: x + a.length, endY: y + b.length, onRight }
  }).sort((a, b) => a.x - b.x)
  let i = 0, j = 0, cut: [number, number] | undefined
  for (const change of changes) {
    if (i > change.x || j > change.y || left.slice(i, change.x) !== right.slice(j, change.y) || (cut && !change.onRight)) {
      throw new Error('Inconsistent table order')
    }
    if (change.onRight) cut ??= [change.x, change.y]
    i = change.endX
    j = change.endY
  }
  if (left.slice(i) !== right.slice(j)) throw new Error('Different shared text')
  return cut ?? [left.length, right.length]
}
