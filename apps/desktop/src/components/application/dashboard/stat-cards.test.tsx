import { RiBarChart2Line } from "@remixicon/react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { StatCards } from "./stat-cards"

const icon = RiBarChart2Line

const stats = [
  { icon, label: "Backend", value: "Compilado y corriendo", delta: "", deltaColor: "neutral" },
  {
    icon,
    label: "Commit",
    value: "a1b2c3d4e5f6a7b8c9d0e5f6a7b8c9d0e5f6a7b8",
    delta: "-2.1%",
    deltaColor: "rose",
  },
] as const

const valueTags = (html: string, marker: string) =>
  html.match(new RegExp(`<p class="[^"]*${marker}[^"]*">`, "g")) ?? []

const chipTag = (html: string) =>
  html.match(/<span class="[^"]*rounded-md px-1\.5[^"]*">/)?.[0] ?? ""

describe("StatCards plain variant", () => {
  it("wraps long values inside the card instead of clipping them", () => {
    const html = renderToStaticMarkup(<StatCards stats={[...stats]} />)
    expect(html).toContain("min-h-[132px]")
    expect(html).not.toMatch(/[\s"]h-\[132px\]/)
    expect(html).toContain("[overflow-wrap:anywhere]")
    const tags = valueTags(html, "text-title-1-medium")
    expect(tags).toHaveLength(2)
    for (const tag of tags) {
      expect(tag).toContain("min-w-0")
      expect(tag).not.toContain("whitespace-nowrap")
    }
  })

  it("wraps long delta chips inside the card instead of clipping them", () => {
    const html = renderToStaticMarkup(
      <StatCards
        stats={[
          {
            icon,
            label: "Despliegue",
            value: "42",
            delta: "vs previous deploy",
            deltaColor: "neutral",
          },
        ]}
      />,
    )
    expect(chipTag(html)).toContain("whitespace-normal")
    expect(chipTag(html)).toContain("max-w-full")
    expect(chipTag(html)).not.toContain("whitespace-nowrap")
  })

  it("keeps rendering the delta chip and omits it when empty", () => {
    const withDelta = renderToStaticMarkup(
      <StatCards stats={[{ icon, label: "Commit", value: "42", delta: "-2.1%", deltaColor: "rose" }]} />,
    )
    expect(chipTag(withDelta)).not.toBe("")
    const withoutDelta = renderToStaticMarkup(
      <StatCards stats={[{ icon, label: "Commit", value: "42", delta: "", deltaColor: "rose" }]} />,
    )
    expect(chipTag(withoutDelta)).toBe("")
  })
})

describe("StatCards footer variant", () => {
  it("wraps display-size values instead of clipping them", () => {
    const html = renderToStaticMarkup(
      <StatCards
        variant="footer"
        stats={[
          {
            icon,
            label: "Endpoint",
            value: "https://api.example.com/v1/metrics/summary",
            delta: "+12.4%",
            deltaColor: "lime",
          },
        ]}
      />,
    )
    expect(html).toContain("[overflow-wrap:anywhere]")
    const tags = valueTags(html, "text-display-4-medium")
    expect(tags).toHaveLength(1)
    for (const tag of tags) {
      expect(tag).not.toContain("whitespace-nowrap")
    }
  })
})
