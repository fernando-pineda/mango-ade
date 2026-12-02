import { describe, expect, it } from "vitest"

import { formatBotApiError, isTransientApiError, splitAssistantErrorSuffix } from "./error-format"

const MISTRAL_CLOUDFLARE_520 = `<!DOCTYPE html>
<!--[if lt IE 7]> <html class="no-js ie6 oldie" lang="en-US"> <![endif]-->
<!--[if IE 7]>    <html class="no-js ie7 oldie" lang="en-US"> <![endif]-->
<!--[if gt IE 8]><!--> <html class="no-js" lang="en-US"> <!--<![endif]-->
<head>
<title>api.mistral.ai | 520: Web server is returning an unknown error</title>
<meta charset="UTF-8" />
<style>body{margin:0;padding:0;font-family:sans-serif} .cf-error{color:red}</style>
<script>window.__cfRLUnblockHandlers = true;</script>
</head>
<body>
<div id="cf-wrapper">
  <h1>Error 520</h1>
  <p>Web server is returning an unknown error</p>
</div>
</body>
</html>`

describe("formatBotApiError", () => {
  it("sanitizes raw Cloudflare 520 HTML error pages and marks them retryable", () => {
    const formatted = formatBotApiError(MISTRAL_CLOUDFLARE_520)
    expect(formatted.retryable).toBe(true)
    expect(formatted.summary).toContain("520")
    expect(formatted.summary).toContain("Retry")
    expect(formatted.summary).not.toContain("<!DOCTYPE")
    expect(formatted.summary).not.toContain("<style>")
    expect(formatted.detail).toContain("api.mistral.ai | 520: Web server is returning an unknown error")
    expect(formatted.detail).not.toContain("<")
    expect(formatted.detail).not.toContain("font-family")
    expect(isTransientApiError(MISTRAL_CLOUDFLARE_520)).toBe(true)
  })

  it("handles 502 and 504 HTML gateway error pages cleanly", () => {
    const html502 = `<html><head><title>502 Bad Gateway</title></head><body><center><h1>502 Bad Gateway</h1></center></body></html>`
    const html504 = `<!doctype html><html><head><title>api.example.com | 504: Gateway time-out</title></head><body><h1>Gateway time-out</h1></body></html>`

    const err502 = formatBotApiError(html502)
    expect(err502.retryable).toBe(true)
    expect(err502.summary).toContain("502")
    expect(err502.detail).toBe("502 Bad Gateway")

    const err504 = formatBotApiError(html504)
    expect(err504.retryable).toBe(true)
    expect(err504.summary).toContain("504")
    expect(err504.detail).toContain("504: Gateway time-out")
  })

  it("classifies timeouts and network drops as retryable with concise summaries", () => {
    const timeoutErr = formatBotApiError("request failed: ETIMEDOUT after 30000ms")
    expect(timeoutErr.retryable).toBe(true)
    expect(timeoutErr.summary.toLowerCase()).toContain("timed out")
    expect(isTransientApiError("QUIC stream closed unexpectedly")).toBe(true)
    expect(isTransientApiError("Host is unreachable (ECONNRESET)")).toBe(true)
    expect(isTransientApiError("not connected to Host")).toBe(true)
  })

  it("keeps normal errors concise, bounds oversized plain errors, and marks them non-retryable", () => {
    const normal = formatBotApiError("Invalid API key configured for provider")
    expect(normal).toEqual({
      summary: "Invalid API key configured for provider",
      detail: null,
      retryable: false,
    })

    const huge = "Validation failed: " + "segment ".repeat(120)
    const bounded = formatBotApiError(huge)
    expect(bounded.retryable).toBe(false)
    expect(bounded.summary.length).toBeLessThanOrEqual(200)
    expect(bounded.detail).not.toBeNull()
    expect(bounded.detail?.length ?? 0).toBeLessThanOrEqual(240)
  })
})

describe("splitAssistantErrorSuffix", () => {
  it("separates persisted [<!DOCTYPE...>] assistant error suffixes while leaving normal brackets intact", () => {
    const withBody = `Here is what I found so far.

[${MISTRAL_CLOUDFLARE_520}]`
    const split = splitAssistantErrorSuffix(withBody)
    expect(split.body).toBe("Here is what I found so far.")
    expect(split.errorRaw).toContain("520: Web server is returning an unknown error")

    const normal = "See docs [section 1] for details."
    expect(splitAssistantErrorSuffix(normal)).toEqual({
      body: normal,
      errorRaw: null,
    })
  })
})
