import { describe, expect, it } from "vitest"

import { base64ToBytes, bytesToBase64, Chunker, floatToPcm16, level, pcm16ToFloat, Resampler } from "./voice-audio"

describe("voice audio", () => {
  it("resamples a stream block by block without losing or drifting samples", () => {
    const resampler = new Resampler(48_000, 16_000)
    const ramp = Float32Array.from({ length: 4800 }, (_, index) => index / 4800)
    let total = 0
    let last = -1
    for (let start = 0; start < ramp.length; start += 128) {
      for (const sample of resampler.push(ramp.slice(start, start + 128))) {
        expect(sample).toBeGreaterThan(last)
        last = sample
        total += 1
      }
    }
    expect(total).toBeGreaterThanOrEqual(1599)
    expect(total).toBeLessThanOrEqual(1600)
  })

  it("resamples 44.1 kHz to 16 kHz at the right rate", () => {
    const resampler = new Resampler(44_100, 16_000)
    let total = 0
    for (let block = 0; block < 100; block += 1) total += resampler.push(new Float32Array(441)).length
    expect(Math.abs(total - 16_000)).toBeLessThanOrEqual(1)
  })

  it("packs 100 ms chunks and keeps the remainder for the next block", () => {
    const chunker = new Chunker(1600)
    expect(chunker.push(new Float32Array(1000))).toHaveLength(0)
    const chunks = chunker.push(new Float32Array(2500))
    expect(chunks).toHaveLength(2)
    expect(chunks.every((chunk) => chunk.length === 1600)).toBe(true)
    expect(chunker.push(new Float32Array(1500))).toHaveLength(1)
  })

  it("converts float samples to little-endian 16-bit PCM and back", () => {
    const pcm = floatToPcm16(Float32Array.from([0, 1, -1, 0.5, 2]))
    expect(Array.from(pcm.slice(0, 6))).toEqual([0, 0, 0xff, 0x7f, 0x00, 0x80])
    const back = pcm16ToFloat(pcm)
    expect(back[1]).toBeCloseTo(1, 3)
    expect(back[2]).toBe(-1)
    expect(back[3]).toBeCloseTo(0.5, 3)
    expect(back[4]).toBeCloseTo(1, 3)
  })

  it("round-trips base64 and measures a bounded level", () => {
    const bytes = Uint8Array.from({ length: 70_000 }, (_, index) => index % 256)
    expect(base64ToBytes(bytesToBase64(bytes))).toEqual(bytes)
    expect(level(new Float32Array(10))).toBe(0)
    expect(level(Float32Array.from([1, -1, 1, -1]))).toBe(1)
  })
})
