const WITH_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i
const WITHOUT_SLASHES = ["about:", "data:", "file:", "view-source:", "chrome:"]
const LOCAL_HOST = /^(localhost|\d+\.\d+\.\d+\.\d+|\[[0-9a-f:]+\])(:\d+)?(\/|$)/i

export function addressUrl(typed: string): string {
  const text = typed.trim()
  const lower = text.toLowerCase()
  if (WITH_SCHEME.test(text) || WITHOUT_SLASHES.some((scheme) => lower.startsWith(scheme))) return text
  return `${LOCAL_HOST.test(text) ? "http" : "https"}://${text}`
}
