const WITHOUT_SLASHES = ["about:", "data:", "file:", "view-source:", "chrome:"]
const LOCAL_HOST = /^(localhost|127\.\d+\.\d+\.\d+|\d+\.\d+\.\d+\.\d+|\[[0-9a-f:]+\])(:\d+)?(\/|$)/i

export function addressUrl(typed: string): string {
  const text = typed.trim()
  const lower = text.toLowerCase()
  if (text.includes("://") || WITHOUT_SLASHES.some((scheme) => lower.startsWith(scheme))) return text
  return `${LOCAL_HOST.test(text) ? "http" : "https"}://${text}`
}
