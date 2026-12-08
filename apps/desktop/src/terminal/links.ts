import type { EntryKind } from "@/lib/ipc"
import { report } from "@/lib/report"

type Candidate = { start: number; end: number; kind: "url" | "path"; target: string }

type CellPosition = { x: number; y: number }

type LogicalLine = { text: string; positions: readonly CellPosition[] }

export type TappedLink = { kind: "uri" | "url" | "path"; target: string }

export type FoundLink = {
  range: { start: CellPosition; end: CellPosition }
  text: string
  target: string
  kind: "url" | EntryKind
}

type CellLike = {
  getChars: () => string
  getWidth: () => number
  hasExtendedAttrs?: () => number | boolean
  extended?: { readonly urlId?: number }
}
type LineLike = { readonly length: number; readonly isWrapped: boolean; getCell: (x: number) => CellLike | undefined }

const MAX_CANDIDATES = 32
const URL_PATTERN = /\bhttps?:\/\/[^\s<>"'`]+/g
const URL_TAIL = /\bhttps?:\/\/[^\s<>"'`]+$/
const URL_CHAR = /^[^\s<>"'`]$/
const MAX_JOINED_ROWS = 16
const TOKEN_PATTERN = /[^\s"'`<>()[\]{}|;,=]+/g
const TRAILING_PUNCTUATION = /[.,;:!?]+$/
const LOCATION_SUFFIX = /(?::\d+){1,2}$/
const EXTENSION = /[^./]\.[A-Za-z][A-Za-z0-9]{0,9}$/
const CLOSERS: Record<string, string> = { ")": "(", "]": "[", "}": "{" }

function count(text: string, char: string): number {
  return text.split(char).length - 1
}

function trimUrl(url: string): string {
  let trimmed = url.replace(TRAILING_PUNCTUATION, "")
  for (;;) {
    const last = trimmed.at(-1) ?? ""
    const opener = CLOSERS[last]
    if (opener === undefined || count(trimmed, opener) >= count(trimmed, last)) return trimmed
    trimmed = trimmed.slice(0, -1).replace(TRAILING_PUNCTUATION, "")
  }
}

function isPathLike(token: string): boolean {
  if (token.includes("://")) return false
  if (token.startsWith("/")) return token.length > 1 && !token.startsWith("//")
  if (token.startsWith("~/") || token.startsWith("./") || token.startsWith("../")) return true
  return /[^/]\/[^/]/.test(token) || EXTENSION.test(token)
}

export function findLinks(text: string): Candidate[] {
  const found: Candidate[] = []
  for (const match of text.matchAll(URL_PATTERN)) {
    const target = trimUrl(match[0])
    found.push({ start: match.index, end: match.index + target.length, kind: "url", target })
  }
  const urls = [...found]
  for (const match of text.matchAll(TOKEN_PATTERN)) {
    const start = match.index
    if (urls.some((url) => start < url.end && start + match[0].length > url.start)) continue
    const target = match[0].replace(TRAILING_PUNCTUATION, "").replace(LOCATION_SUFFIX, "")
    if (isPathLike(target)) found.push({ start, end: start + target.length, kind: "path", target })
  }
  return found.sort((a, b) => a.start - b.start).slice(0, MAX_CANDIDATES)
}

export function resolvePath(target: string, cwd: string, home: string): string {
  const absolute = target.startsWith("/")
    ? target
    : target.startsWith("~/")
      ? `${home}/${target.slice(2)}`
      : `${cwd}/${target}`
  const parts: string[] = []
  for (const part of absolute.split("/")) {
    if (part === "" || part === ".") continue
    if (part === "..") parts.pop()
    else parts.push(part)
  }
  return `/${parts.join("/")}`
}

export function parseFileUri(uri: string): string | null {
  const match = /^file:\/\/[^/]*(\/.*)$/i.exec(uri)
  if (!match?.[1]) return null
  try {
    return resolvePath(decodeURIComponent(match[1]), "/", "/")
  } catch {
    return null
  }
}

function softStart(getLine: (y: number) => LineLike | undefined, row: number): number {
  let first = row
  while (first > 0 && getLine(first)?.isWrapped) first -= 1
  return first
}

function softEnd(getLine: (y: number) => LineLike | undefined, row: number): number {
  let last = row
  while (getLine(last + 1)?.isWrapped) last += 1
  return last
}

function firstChars(line: LineLike): string {
  for (let x = 0; x < line.length; x += 1) {
    const chars = line.getCell(x)?.getChars() ?? ""
    if (chars.trim() !== "") return chars
  }
  return ""
}

function breaksAfter(getLine: (y: number) => LineLike | undefined, last: number): boolean {
  const end = getLine(last)
  const next = getLine(last + 1)
  if (!end || !next || next.isWrapped) return false
  const edge = end.getCell(end.length - 1)?.getChars() ?? ""
  return URL_CHAR.test(edge) && URL_CHAR.test(firstChars(next).charAt(0))
}

function appendRows(
  getLine: (y: number) => LineLike | undefined,
  first: number,
  last: number,
  line: { text: string; positions: CellPosition[] },
  skipIndent: boolean,
) {
  let indent = skipIndent
  for (let y = first; y <= last; y += 1) {
    const row = getLine(y)
    if (!row) return
    for (let x = 0; x < row.length; x += 1) {
      const cell = row.getCell(x)
      if (!cell || cell.getWidth() === 0) continue
      const chars = cell.getChars() || " "
      if (indent && chars.trim() === "") continue
      indent = false
      line.text += chars
      for (let unit = 0; unit < chars.length; unit += 1) line.positions.push({ x: x + 1, y: y + 1 })
    }
  }
}

export function readLogicalLine(getLine: (y: number) => LineLike | undefined, row: number): LogicalLine {
  let first = softStart(getLine, row)
  for (let hops = 0; hops < MAX_JOINED_ROWS && first > 0 && breaksAfter(getLine, first - 1); hops += 1) {
    first = softStart(getLine, first - 1)
  }
  let line = { text: "", positions: [] as CellPosition[] }
  for (let segment = first, hops = 0; ; hops += 1) {
    const last = softEnd(getLine, segment)
    appendRows(getLine, segment, last, line, line.text !== "")
    const joins = hops < MAX_JOINED_ROWS && breaksAfter(getLine, last) && URL_TAIL.test(line.text)
    if (!joins) {
      if (last >= row) return line
      line = { text: "", positions: [] }
    }
    segment = last + 1
  }
}

export function linkAt(
  getLine: (y: number) => LineLike | undefined,
  row: number,
  col: number,
  uriOf: (id: number) => string | undefined,
): TappedLink | null {
  const cell = getLine(row)?.getCell(col - 1)
  const id = cell?.hasExtendedAttrs?.() ? cell.extended?.urlId : undefined
  const uri = id ? uriOf(id) : undefined
  if (uri !== undefined) return { kind: "uri", target: uri }
  const line = readLogicalLine(getLine, row)
  for (const candidate of findLinks(line.text)) {
    const start = line.positions[candidate.start]
    const end = line.positions[candidate.end - 1]
    if (!start || !end) continue
    const afterStart = row + 1 > start.y || (row + 1 === start.y && col >= start.x)
    const beforeEnd = row + 1 < end.y || (row + 1 === end.y && col <= end.x)
    if (afterStart && beforeEnd) return { kind: candidate.kind, target: candidate.target }
  }
  return null
}

export async function linksForLine(
  line: LogicalLine,
  row: number,
  resolve: ((target: string) => string) | null,
  kinds: (paths: string[]) => Promise<(EntryKind | null)[]>,
): Promise<FoundLink[]> {
  const urls: FoundLink[] = []
  const paths: Omit<FoundLink, "kind">[] = []
  for (const candidate of findLinks(line.text)) {
    const start = line.positions[candidate.start]
    const end = line.positions[candidate.end - 1]
    if (!start || !end || start.y > row || end.y < row) continue
    const shown = { range: { start, end }, text: line.text.slice(candidate.start, candidate.end) }
    if (candidate.kind === "url") urls.push({ ...shown, target: candidate.target, kind: "url" })
    else if (resolve) paths.push({ ...shown, target: resolve(candidate.target) })
  }
  if (paths.length === 0) return urls
  const found = await kinds(paths.map((link) => link.target)).catch((error: unknown) => {
    report(error)
    return []
  })
  const existing = paths.flatMap((link, index) => {
    const kind = found[index]
    return kind ? [{ ...link, kind }] : []
  })
  return [...urls, ...existing].sort((a, b) => a.range.start.y - b.range.start.y || a.range.start.x - b.range.start.x)
}
