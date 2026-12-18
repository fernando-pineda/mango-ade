import { describe, expect, it } from "vitest"

import { dayDividers, dayLabel, formatMessageMoment, formatMessageTime } from "./chat-time"

const at = (year: number, month: number, day: number, hour = 12, minute = 0) => new Date(year, month - 1, day, hour, minute).getTime()
const NOW = at(2026, 12, 18, 18, 30)

describe("chat time", () => {
  it("labels today, yesterday and older days, with the year only when it differs", () => {
    expect(dayLabel(at(2026, 12, 18, 0, 5), NOW, "en-US")).toBe("Today")
    expect(dayLabel(at(2026, 12, 17, 23, 59), NOW, "en-US")).toBe("Yesterday")
    expect(dayLabel(at(2026, 12, 16), NOW, "en-US")).toBe("Dec 16")
    expect(dayLabel(at(2025, 12, 16), NOW, "en-US")).toBe("Dec 16, 2025")
  })

  it("treats yesterday across a month boundary", () => {
    expect(dayLabel(at(2026, 11, 30, 23), at(2026, 12, 1, 8), "en-US")).toBe("Yesterday")
  })

  it("formats the short time and the full moment for the hover title", () => {
    expect(formatMessageTime(at(2026, 12, 18, 12, 45), "en-US")).toBe("12:45 PM")
    expect(formatMessageMoment(at(2026, 12, 18, 12, 45), "en-US")).toContain("Dec 18, 2026")
  })

  it("puts a divider before the first dated message and at every local day change", () => {
    const messages = [
      { sentAtMs: 0 },
      { sentAtMs: at(2026, 12, 17, 23, 58) },
      { sentAtMs: at(2026, 12, 17, 23, 59) },
      { sentAtMs: at(2026, 12, 18, 0, 1) },
      { sentAtMs: at(2026, 12, 18, 9) },
    ]
    expect([...dayDividers(messages)]).toEqual([1, 3])
  })

  it("has no divider for an empty or undated transcript", () => {
    expect(dayDividers([]).size).toBe(0)
    expect(dayDividers([{ sentAtMs: 0 }]).size).toBe(0)
  })
})
