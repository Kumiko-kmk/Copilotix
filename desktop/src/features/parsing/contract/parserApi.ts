
/** Parser service origin; Main only talks to this host for parsing. */

export const PARSER_API_ORIGIN = 'https://mineru.net'

/** The UI only offers the choice. Utility checks the stored PDF again. */
export const MAX_RANGE_BYTES = 8 * 1024 * 1024
export function rangeCount(pages: number): number {
  if (!Number.isInteger(pages) || pages < 8 || pages > 30) return 0
  return pages < 12 ? 2 : 3
}
