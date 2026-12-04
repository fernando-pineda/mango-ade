import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { SessionRow } from "@/sidebar/session-row"
import type { SessionEntry } from "@/state/places"

import { MobileHandoffOverlay } from "./mobile-handoff-overlay"

function sampleEntry(mobileViewing: boolean): SessionEntry {
  return {
    key: "host:7",
    place: "host",
    placeLabel: "vps",
    parentKey: null,
    agentKey: "host:7",
    session: {
      id: 7,
      parent: null,
      name: "Builder",
      cwd: "/srv/app",
      state: "working",
      statusText: null,
      lastActivityMs: 1_000,
      program: "claude",
      running: true,
      mobileViewing,
      ownerBot: null,
    },
  }
}

describe("SessionRow mobile indicator", () => {
  it("renders smartphone icon on the right when mobileViewing is true", () => {
    const html = renderToStaticMarkup(
      <SessionRow
        collapsed={false}
        editor={null}
        entering={false}
        entry={sampleEntry(true)}
        guides={[]}
        hasChildren={false}
        mobileViewing
        now={2_000}
        selected={false}
        unseen={false}
        onPointerDown={() => {}}
      />,
    )
    expect(html).toContain('data-mobile-viewing="true"')
    expect(html).toContain('title="Viewing on mobile"')
    expect(html).toContain(">smartphone<")
  })

  it("omits smartphone icon when mobileViewing is false", () => {
    const html = renderToStaticMarkup(
      <SessionRow
        collapsed={false}
        editor={null}
        entering={false}
        entry={sampleEntry(false)}
        guides={[]}
        hasChildren={false}
        mobileViewing={false}
        now={2_000}
        selected={false}
        unseen={false}
        onPointerDown={() => {}}
      />,
    )
    expect(html).not.toContain('data-mobile-viewing="true"')
  })
})

describe("MobileHandoffOverlay", () => {
  it("renders takeover dialog with View on desktop button when open", () => {
    const html = renderToStaticMarkup(
      <MobileHandoffOverlay open sessionName="Builder" takingOver={false} onTakeover={() => {}} />,
    )
    expect(html).toContain('data-mobile-handoff="true"')
    expect(html).toContain("Viewing on mobile")
    expect(html).toContain("Builder")
    expect(html).toContain("View on desktop")
  })

  it("renders nothing when closed", () => {
    const html = renderToStaticMarkup(
      <MobileHandoffOverlay open={false} sessionName="Builder" takingOver={false} onTakeover={() => {}} />,
    )
    expect(html).toBe("")
  })
})
