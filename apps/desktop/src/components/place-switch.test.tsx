import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import type { PlaceSnapshot } from "@/lib/ipc"

import { PlaceSwitch } from "./place-switch"

const PLACES: PlaceSnapshot[] = [
  { place: "host", label: "vps", status: { kind: "connected", daemonVersion: "1", display: true }, sessions: [] },
  { place: "mac", label: "Mac", status: { kind: "connected", daemonVersion: "1", display: false }, sessions: [] },
  { place: "local", label: "this mac", status: { kind: "connected", daemonVersion: "1", display: false }, sessions: [] },
]

describe("PlaceSwitch multi-host", () => {
  it("renders every place and marks the selected one", () => {
    const html = renderToStaticMarkup(<PlaceSwitch places={PLACES} value="mac" onValueChange={() => {}} />)
    expect(html).toContain("vps")
    expect(html).toContain("Mac")
    expect(html).toContain("this mac")
    expect(html).toMatch(/aria-pressed="true"[^>]*>[^<]*Mac|Mac[^<]*<\/[^>]*aria-pressed="true"/)
  })
})
