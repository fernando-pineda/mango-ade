export const LOGIN_SHELL = ["sh", "-c", 'exec "${SHELL:-/bin/sh}" -l']

const PLAIN_WORDS = /^[\w@%+=:,./-]+(\s+[\w@%+=:,./-]+)*$/
const ENV_PREFIX = /^\S*=/

export function shellLine(line: string): string[] {
  const trimmed = line.trim()
  if (trimmed === "") return LOGIN_SHELL
  if (PLAIN_WORDS.test(trimmed) && !ENV_PREFIX.test(trimmed)) return trimmed.split(/\s+/)
  return ["sh", "-c", line]
}
