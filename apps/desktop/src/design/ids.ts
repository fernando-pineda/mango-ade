export function newNodeId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(5))
  return `n${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`
}

export function newOrigin(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8))
  return `ui-${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`
}
