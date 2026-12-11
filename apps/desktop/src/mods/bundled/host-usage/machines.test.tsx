import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import type { PlaceSnapshot } from "@/lib/ipc"

import { modApi } from "../../api"

import { Machines } from "./machines"

const HOST: PlaceSnapshot = { place: "host", label: "vps", status: { kind: "connected", daemonVersion: "1", display: true }, sessions: [] }
const MAC: PlaceSnapshot = { place: "mac", label: "Mac", status: { kind: "unreachable", reason: "gone" }, sessions: [] }

describe("host usage machines", () => {
  it("lists every machine as a collapsed row with its status", () => {
    const html = renderToStaticMarkup(<Machines mango={modApi({}, () => undefined)} places={[HOST, MAC]} />)
    expect(html.match(/<button[^>]*aria-expanded="false"/g)).toHaveLength(2)
    expect(html).toContain("vps")
    expect(html).toContain("Mac")
    expect(html).toContain('data-place="host"')
    expect(html).toContain('data-status="unreachable"')
    expect(html).toContain("unreachable")
    expect(html).not.toContain("data-machine-card")
  })
})
