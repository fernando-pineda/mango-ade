import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { DaemonStartupNotice } from "./daemon-startup-banner"

describe("DaemonStartupNotice", () => {
  it("renders nothing when healthy", () => {
    const html = renderToStaticMarkup(<DaemonStartupNotice issue={null} />)
    expect(html).toBe("")
  })

  it("renders AppTranslocation guidance with path and log path", () => {
    const html = renderToStaticMarkup(
      <DaemonStartupNotice
        issue={{
          kind: "appTranslocated",
          path: "/private/var/folders/xx/T/AppTranslocation/1234/d/Mango.app/Contents/MacOS/mango-desktop",
          logPath: "/Users/test/.local/state/mango/daemon.log",
        }}
        onDismiss={() => {}}
      />,
    )
    expect(html).toContain('data-daemon-startup-banner="appTranslocated"')
    expect(html).toContain('role="alert"')
    expect(html).toContain("AppTranslocation")
    expect(html).toContain("/Applications")
    expect(html).toContain("~/Applications")
    expect(html).toContain("/Users/test/.local/state/mango/daemon.log")
  })

  it("renders daemon startup failure message and falls back to default log path", () => {
    const html = renderToStaticMarkup(
      <DaemonStartupNotice
        issue={{
          kind: "startFailed",
          message: "Local daemon exited before ready (exit status: 1).",
          logPath: null,
        }}
      />,
    )
    expect(html).toContain('data-daemon-startup-banner="startFailed"')
    expect(html).toContain("Local daemon failed to start")
    expect(html).toContain("Local daemon exited before ready (exit status: 1).")
    expect(html).toContain("~/.local/state/mango/daemon.log")
  })
})