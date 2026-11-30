const SPS = 7

function nalUnits(data: Uint8Array): Uint8Array[] {
  const starts: number[] = []
  for (let at = 0; at + 2 < data.length; at++) {
    if (data[at] === 0 && data[at + 1] === 0 && data[at + 2] === 1) {
      starts.push(at + 3)
      at += 2
    }
  }
  return starts.map((start, index) => {
    const next = starts[index + 1]
    return data.subarray(start, next === undefined ? data.length : next - 3)
  })
}

function hex(byte: number | undefined): string {
  return (byte ?? 0).toString(16).padStart(2, "0")
}

export type StreamFormat = { codec: string; sps: string }

export function formatOf(keyFrame: Uint8Array): StreamFormat | null {
  const sps = nalUnits(keyFrame).find((unit) => ((unit[0] ?? 0) & 0x1f) === SPS)
  if (!sps || sps.length < 4) return null
  return { codec: `avc1.${hex(sps[1])}${hex(sps[2])}${hex(sps[3])}`, sps: Array.from(sps, hex).join("") }
}
