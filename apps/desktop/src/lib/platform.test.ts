import { describe, expect, it } from "vitest"

import { isAndroid, isIos, isMobileMode } from "./platform"

const PIXEL = "Mozilla/5.0 (Linux; Android 16; Pixel 9 Pro) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/143.0.0.0 Mobile Safari/537.36"
const GALAXY_TAB = "Mozilla/5.0 (Linux; Android 15; SM-X920) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/143.0.0.0 Safari/537.36"
const IPAD = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)"
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)"
const LINUX = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)"

describe("platform detection", () => {
  it("recognizes Android phones and tablets by their WebView user agent", () => {
    expect(isAndroid(PIXEL)).toBe(true)
    expect(isAndroid(GALAXY_TAB)).toBe(true)
    expect(isAndroid(LINUX)).toBe(false)
    expect(isIos(PIXEL, 5)).toBe(false)
  })

  it("keeps iPads that report a Mac user agent on iOS and real Macs on desktop", () => {
    expect(isIos(IPAD, 5)).toBe(true)
    expect(isIos(MAC, 0)).toBe(false)
  })

  it("runs the mobile client on iOS and Android, or with ?mobile=1 elsewhere", () => {
    expect(isMobileMode("", false, true)).toBe(true)
    expect(isMobileMode("", true, false)).toBe(true)
    expect(isMobileMode("?mobile=1", false, false)).toBe(true)
    expect(isMobileMode("?mobile=0", false, false)).toBe(false)
    expect(isMobileMode("", false, false)).toBe(false)
  })
})
