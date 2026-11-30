import { describe, expect, it } from "vitest"

import { formatOf } from "./h264"

const START = [0, 0, 0, 1]
const PPS = [0x68, 0xce, 0x3c, 0x80]

function keyFrame(sps: number[]): Uint8Array {
  return new Uint8Array([...START, ...sps, ...START, ...PPS, ...START, 0x65, 0x88])
}

describe("H.264 stream format", () => {
  it("reads the codec from the SPS and tells a new size apart by its SPS", () => {
    const small = formatOf(keyFrame([0x67, 0x42, 0xc0, 0x1f, 0xda, 0x01]))
    const large = formatOf(keyFrame([0x67, 0x42, 0xc0, 0x1f, 0xda, 0x02]))
    expect(small?.codec).toBe("avc1.42c01f")
    expect(large?.codec).toBe(small?.codec)
    expect(large?.sps).not.toBe(small?.sps)
    expect(formatOf(new Uint8Array([...START, 0x65, 0x88]))).toBeNull()
  })
})
