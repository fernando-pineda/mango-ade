export type PromptInputAttachmentFile = {
  id: string
  name: string
  mediaType: string
  size: number
  url: string
  file: File
  path?: string
}

const MAX_INLINE_TEXT_BYTES = 32_768

const TEXT_EXTENSIONS = new Set([
  ".c",
  ".cc",
  ".cfg",
  ".conf",
  ".cpp",
  ".css",
  ".csv",
  ".diff",
  ".env",
  ".go",
  ".h",
  ".html",
  ".ini",
  ".java",
  ".js",
  ".json",
  ".jsx",
  ".log",
  ".md",
  ".mjs",
  ".patch",
  ".py",
  ".rb",
  ".rs",
  ".sh",
  ".sql",
  ".svg",
  ".toml",
  ".ts",
  ".tsx",
  ".txt",
  ".xml",
  ".yaml",
  ".yml",
  ".zsh",
])

export function formatAttachmentSize(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`
  const mb = kb / 1024
  return `${mb.toFixed(mb >= 100 ? 0 : 1)} MB`
}

export function extractFilePath(file: File): string | undefined {
  if ("path" in file) {
    const candidate = (file as { path?: unknown }).path
    if (typeof candidate === "string" && candidate.length > 0) return candidate
  }
  return undefined
}

export function isReadableTextFile(file: File): boolean {
  if (file.type.startsWith("text/")) return true
  if (file.type === "application/json" || file.type === "application/xml" || file.type === "application/javascript") {
    return true
  }
  const dot = file.name.lastIndexOf(".")
  if (dot < 0) return false
  return TEXT_EXTENSIONS.has(file.name.slice(dot).toLowerCase())
}

function shellQuote(value: string): string {
  if (/^[a-zA-Z0-9._/@:-]+$/.test(value)) return value
  return `'${value.replace(/'/g, "'\\''")}'`
}

export async function formatPromptWithAttachments(
  text: string,
  files: readonly PromptInputAttachmentFile[],
): Promise<string> {
  const trimmed = text.trim()
  if (files.length === 0) return trimmed

  const blocks = await Promise.all(
    files.map(async (item) => {
      const size = formatAttachmentSize(item.size)
      const location = item.path ? `, path: ${item.path}` : ""
      if (isReadableTextFile(item.file) && item.size > 0 && item.size <= MAX_INLINE_TEXT_BYTES) {
        const content = await item.file.text()
        return `[Attached file: ${item.name} (${size}${location})]\n\`\`\`\n${content.trimEnd()}\n\`\`\``
      }
      const typeLabel = item.mediaType.length > 0 ? `${item.mediaType}, ` : ""
      return `[Attached file: ${item.name} (${typeLabel}${size}${location})]`
    }),
  )

  return [trimmed, ...blocks].filter((part) => part.length > 0).join("\n\n")
}

export function splitNativeAttachmentPaths(files: readonly PromptInputAttachmentFile[]): {
  nativePaths: string[]
  fallbackFiles: PromptInputAttachmentFile[]
} {
  const nativePaths: string[] = []
  const fallbackFiles: PromptInputAttachmentFile[] = []
  for (const item of files) {
    if (item.path !== undefined) {
      nativePaths.push(item.path)
    } else {
      fallbackFiles.push(item)
    }
  }
  return { nativePaths, fallbackFiles }
}

export function formatTerminalFallbackAttachments(files: readonly PromptInputAttachmentFile[]): string {
  return files.map((item) => shellQuote(item.name)).join(" ")
}