import { describe, expect, it } from "vitest"

import { addressUrl } from "./address"

describe("addressUrl", () => {
  it.each([
    ["example.com", "https://example.com"],
    ["example.com:8080/x", "https://example.com:8080/x"],
    ["localhost:3000", "http://localhost:3000"],
    ["192.168.1.5:3000", "http://192.168.1.5:3000"],
    ["[::1]:8080/", "http://[::1]:8080/"],
    ["  https://example.com/a?b=1  ", "https://example.com/a?b=1"],
    ["http://localhost:3000", "http://localhost:3000"],
    ["about:blank", "about:blank"],
    ["data:text/html,hi", "data:text/html,hi"],
    ["localhost.example.com", "https://localhost.example.com"],
    ["example.com/login?next=https://x", "https://example.com/login?next=https://x"],
  ])("opens %s as %s", (typed, url) => {
    expect(addressUrl(typed)).toBe(url)
  })
})
