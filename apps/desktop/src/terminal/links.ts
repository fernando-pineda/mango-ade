import type { EntryKind } from "@/lib/ipc"
import { report } from "@/lib/report"

type Candidate = { start: number; end: number; kind: "url" | "path"; target: string }

type CellPosition = { x: number; y: number }

type LogicalLine = { text: string; positions: readonly CellPosition[] }

export type FoundLink = {
  range: { start: CellPosition; end: CellPosition }
  text: string
  target: string
  kind: "url" | EntryKind
}

type CellLike = { getChars: () => string; getWidth: () => number }
type LineLike = { readonly length: number; readonly isWrapped: boolean; getCell: (x: number) => CellLike | undefined }

const MAX_CANDIDATES = 32
const URL_PATTERN = /\bhttps?:\/\/[^\s<>"'`]+/g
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

export function readLogicalLine(getLine: (y: number) => LineLike | undefined, row: number): LogicalLine {
  let first = row
  while (first > 0 && getLine(first)?.isWrapped) first -= 1
  let text = ""
  const positions: CellPosition[] = []
  for (let y = first; ; y += 1) {
    const line = getLine(y)
    if (!line || (y > first && !line.isWrapped)) break
    for (let x = 0; x < line.length; x += 1) {
      const cell = line.getCell(x)
      if (!cell || cell.getWidth() === 0) continue
      const chars = cell.getChars() || " "
      text += chars
      for (let unit = 0; unit < chars.length; unit += 1) positions.push({ x: x + 1, y: y + 1 })
    }
  }
  return { text, positions }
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
