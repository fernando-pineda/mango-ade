export type FormattedBotApiError = {
  summary: string
  detail: string | null
  retryable: boolean
}

export const COLD_LOAD_RETRY_DELAYS_MS = [1000, 3000] as const

const SUMMARY_MAX_CHARS = 200
const DETAIL_MAX_CHARS = 240

const HTML_SIGNATURE_RE = /<!doctype\s+html|<html(?:[\s>]|$)|<head(?:[\s>]|$)|<body(?:[\s>]|$)|cf-error-|cf-wrapper/i
const TITLE_TAG_RE = /<title[^>]*>([\s\S]*?)<\/title>/i
const HEADING_TAG_RE = /<h[12][^>]*>([\s\S]*?)<\/h[12]>/i
const SCRIPT_TAG_RE = /<script\b[^>]*>[\s\S]*?<\/script>/gi
const STYLE_TAG_RE = /<style\b[^>]*>[\s\S]*?<\/style>/gi
const COMMENT_RE = /<!--[\s\S]*?-->/g
const TAG_RE = /<[^>]+>/g

const KNOWN_UPSTREAM_CODES = new Set([500, 502, 503, 504, 520, 521, 522, 523, 524, 525, 526, 530, 429])

const HTML_CODE_RE =
  /(?:error\s+code\s*|http(?:\s+status)?\s*[:/]?\s*|\|\s*|\b)(5\d{2}|429)(?=\s*[:|\-<]|\s+(?:bad|service|gateway|web|connection|timeout|a\s+timeout|unknown|origin|internal|too\s+many)|$)/i

const PLAIN_STATUS_RE =
  /(?:(?:http(?:\s+(?:error|status))?|status(?:\s+code)?|error(?:\s+code)?|cloudflare|gateway|upstream|provider)\D{0,18}\b(5\d{2}|429)\b|\b(500|502|503|504|520|521|522|523|524|525|526|530|429)\b\s*(?::|-)?\s*(?:bad\s+gateway|service\s+unavailable|gateway\s+time-?out|web\s+server|connection\s+timed\s+out|a\s+timeout\s+occurred|unknown\s+error|internal\s+server\s+error|too\s+many\s+requests))/i

const TIMEOUT_RE = /\b(?:timed?\s*out|etimedout|deadline\s+exceeded|timeout)\b/i
const NETWORK_DROP_RE =
  /\b(?:econnreset|econnrefused|enotfound|eai_again|epipe|ehostunreach|enetunreach|connection\s+(?:closed|reset|refused|dropped|lost|aborted)|stream\s+closed|closed|unreachable|not\s+connected|broken\s+pipe|socket\s+hang\s+up|network\s+error|failed\s+to\s+fetch|fetch\s+failed)\b/i

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  const sliced = text.slice(0, maxChars - 1)
  const lastSpace = sliced.lastIndexOf(" ")
  const cut = lastSpace > Math.floor(maxChars * 0.6) ? sliced.slice(0, lastSpace) : sliced
  return `${cut.trimEnd()}…`
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, "\"")
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, " ")
    .replace(/&#(\d+);/g, (_match, rawCode: string) => {
      const code = Number(rawCode)
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : ""
    })
    .replace(/&#x([0-9a-f]+);/gi, (_match, rawHex: string) => {
      const code = Number.parseInt(rawHex, 16)
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : ""
    })
}

function stripHtml(html: string): string {
  const withoutBlocks = html
    .replace(COMMENT_RE, " ")
    .replace(SCRIPT_TAG_RE, " ")
    .replace(STYLE_TAG_RE, " ")
    .replace(TAG_RE, " ")
  return decodeHtmlEntities(withoutBlocks).replace(/\s+/g, " ").trim()
}

function looksLikeHtml(text: string): boolean {
  if (HTML_SIGNATURE_RE.test(text)) return true
  return TITLE_TAG_RE.test(text) && /<[a-z][^>]*>/i.test(text)
}

function extractHttpCode(text: string): number | null {
  const match = HTML_CODE_RE.exec(text)
  if (!match?.[1]) return null
  const code = Number(match[1])
  return KNOWN_UPSTREAM_CODES.has(code) ? code : code >= 500 && code <= 599 ? code : null
}

function extractPlainStatusCode(text: string): number | null {
  const match = PLAIN_STATUS_RE.exec(text)
  const rawCode = match?.[1] ?? match?.[2]
  if (!rawCode) return null
  const code = Number(rawCode)
  return KNOWN_UPSTREAM_CODES.has(code) ? code : code >= 500 && code <= 599 ? code : null
}

function upstreamSummary(code: number | null): string {
  switch (code) {
    case 520:
      return "Upstream API error (520) — temporary server issue. Tap Retry to resend."
    case 502:
      return "Upstream API error (502) — bad gateway. Tap Retry to resend."
    case 503:
      return "Upstream API error (503) — service temporarily unavailable. Tap Retry to resend."
    case 504:
    case 524:
      return `Upstream API error (${String(code)}) — gateway timeout. Tap Retry to resend.`
    case 522:
      return "Upstream API error (522) — connection timed out. Tap Retry to resend."
    case 429:
      return "Upstream API rate limit (429) — too many requests. Tap Retry to resend."
    case null:
      return "Upstream API error — temporary server issue. Tap Retry to resend."
    default:
      return `Upstream API error (${String(code)}) — temporary server issue. Tap Retry to resend.`
  }
}

function cleanHtmlReason(raw: string): { code: number | null; detail: string | null } {
  const titleMatch = TITLE_TAG_RE.exec(raw)
  const headingMatch = HEADING_TAG_RE.exec(raw)
  const titleText = titleMatch?.[1] ? stripHtml(titleMatch[1]) : ""
  const headingText = headingMatch?.[1] ? stripHtml(headingMatch[1]) : ""
  const bodyText = stripHtml(raw)

  const code =
    extractHttpCode(titleText) ??
    extractHttpCode(headingText) ??
    extractHttpCode(bodyText)

  const candidate = titleText || headingText || bodyText
  const detail = candidate.length > 0 ? truncateText(candidate, DETAIL_MAX_CHARS) : null
  return { code, detail }
}

export function formatBotApiError(raw: string): FormattedBotApiError {
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    return {
      summary: "Something went wrong.",
      detail: null,
      retryable: false,
    }
  }

  if (looksLikeHtml(trimmed)) {
    const { code, detail } = cleanHtmlReason(trimmed)
    return {
      summary: upstreamSummary(code),
      detail,
      retryable: true,
    }
  }

  const collapsed = trimmed.replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n")
  const singleLine = collapsed.replace(/\s+/g, " ").trim()

  const statusCode = extractPlainStatusCode(singleLine)
  if (statusCode !== null) {
    return {
      summary: upstreamSummary(statusCode),
      detail: truncateText(singleLine, DETAIL_MAX_CHARS),
      retryable: true,
    }
  }

  if (TIMEOUT_RE.test(singleLine)) {
    return {
      summary: "Request timed out — the server took too long to respond. Tap Retry to resend.",
      detail: singleLine.length > 0 ? truncateText(singleLine, DETAIL_MAX_CHARS) : null,
      retryable: true,
    }
  }

  if (NETWORK_DROP_RE.test(singleLine)) {
    return {
      summary: "Connection interrupted — could not reach the server. Tap Retry to resend.",
      detail: singleLine.length > 0 ? truncateText(singleLine, DETAIL_MAX_CHARS) : null,
      retryable: true,
    }
  }

  if (collapsed.length <= SUMMARY_MAX_CHARS) {
    return {
      summary: collapsed,
      detail: null,
      retryable: false,
    }
  }

  return {
    summary: truncateText(singleLine, SUMMARY_MAX_CHARS),
    detail: truncateText(singleLine, DETAIL_MAX_CHARS),
    retryable: false,
  }
}

export function isTransientApiError(raw: string): boolean {
  return formatBotApiError(raw).retryable
}

export function splitAssistantErrorSuffix(text: string): { body: string; errorRaw: string | null } {
  const trimmedEnd = text.trimEnd()
  if (!trimmedEnd.endsWith("]")) {
    return { body: text, errorRaw: null }
  }
  const lower = trimmedEnd.toLowerCase()
  const markers = ["[<!doctype", "[<html"]
  let start = -1
  for (const marker of markers) {
    const idx = lower.lastIndexOf(marker)
    if (idx > start) start = idx
  }
  if (start === -1) {
    return { body: text, errorRaw: null }
  }
  const inner = trimmedEnd.slice(start + 1, -1).trim()
  if (!looksLikeHtml(inner)) {
    return { body: text, errorRaw: null }
  }
  return {
    body: trimmedEnd.slice(0, start).trimEnd(),
    errorRaw: inner,
  }
}
