import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  sendChat: vi.fn(),
  queueChat: vi.fn(),
  isChatBusy: vi.fn(),
  questionnaire: vi.fn(),
}))

vi.mock("./ipc", () => ({ botAttachmentRange: vi.fn() }))
vi.mock("./chat-store", async () => {
  const { createStore } = await import("@/lib/store")
  return {
    chatsStore: createStore(new Map()),
    isChatBusy: mocks.isChatBusy,
    queueChat: mocks.queueChat,
    sendChat: mocks.sendChat,
  }
})
vi.mock("@/components/application/questionnaire/questionnaire", async (original) => {
  const actual = await original<typeof import("@/components/application/questionnaire/questionnaire")>()
  return {
    ...actual,
    Questionnaire: (props: Parameters<typeof actual.Questionnaire>[0]) => {
      mocks.questionnaire(props)
      return actual.Questionnaire(props)
    },
  }
})

import GenerativeUiChart from "./generative-ui-chart"
import GenerativeUiWeather from "./generative-ui-weather"
import { chatsStore } from "./chat-store"
import { answersText, GenerativeUi } from "./generative-ui"
import type { MessageDto, UiComponent } from "./ipc"
import { botKey } from "./store"

function render(component: UiComponent) {
  return renderToStaticMarkup(<GenerativeUi bot={1} component={component} place="host" />)
}

const QUESTIONS: Extract<UiComponent, { kind: "questionnaire" }>["questions"] = [
  {
    id: "scope",
    question: "Which parts should change?",
    select: "multiple",
    options: [
      { value: "api", label: "API", description: "Server routes" },
      { value: "ui", label: "UI" },
    ],
    other: true,
  },
  { id: "when", question: "When should it ship?", select: "single", options: [{ value: "now", label: "Now" }], other: false },
]

describe("GenerativeUi", () => {
  beforeEach(() => {
    mocks.sendChat.mockReset()
    mocks.queueChat.mockReset()
    mocks.isChatBusy.mockReset()
    mocks.questionnaire.mockReset()
    chatsStore.set(new Map())
  })

  it("renders an evidence image from a URL as an img with title, caption and a click to inspect", () => {
    const html = render({
      kind: "image",
      media: { kind: "image", source: { type: "url", url: "https://example.com/shot.svg" }, alt: "Login page", title: "After", caption: "New layout" },
    })
    expect(html).toContain('data-ui="image"')
    expect(html).toContain('<img alt="Login page"')
    expect(html).toContain('src="https://example.com/shot.svg"')
    expect(html).toContain('aria-label="Inspect Login page"')
    expect(html).toContain("After")
    expect(html).toContain("New layout")
    expect(html).not.toContain("<svg")
  })

  it("never loads a non-web URL", () => {
    const html = render({ kind: "image", media: { kind: "image", source: { type: "url", url: "file:///etc/passwd" }, alt: "Bad" } })
    expect(html).not.toContain("<img")
    expect(html).toContain('data-media-state="failed"')
  })

  it("shows a loading frame while an attachment is fetched", () => {
    const html = render({
      kind: "image",
      media: { kind: "image", source: { type: "attachment", id: "shot.png", mimeType: "image/png", size: 10 }, alt: "Shot" },
    })
    expect(html).toContain('data-media-state="loading"')
  })

  it("renders a video with native controls inside a media frame", () => {
    const html = render({
      kind: "video",
      media: { kind: "video", source: { type: "url", url: "https://example.com/demo.mp4" }, alt: "Demo", title: "Walkthrough" },
      poster: { type: "url", url: "https://example.com/poster.png" },
    })
    expect(html).toContain('data-ui="video"')
    expect(html).toContain("<video")
    expect(html).toContain("controls")
    expect(html).toContain('poster="https://example.com/poster.png"')
    expect(html).toContain("Walkthrough")
  })

  it("renders a carousel of mixed images and videos on the BoardUI carousel", () => {
    const html = render({
      kind: "carousel",
      title: "Evidence",
      items: [
        { kind: "image", source: { type: "url", url: "https://example.com/a.png" }, alt: "A", caption: "First" },
        { kind: "video", source: { type: "url", url: "https://example.com/b.mp4" }, alt: "B" },
      ],
    })
    expect(html).toContain('data-ui="carousel"')
    expect(html).toContain('aria-roledescription="carousel"')
    expect(html.match(/aria-roledescription="slide"/g)).toHaveLength(2)
    expect(html).toContain("<video")
    expect(html).toContain("First")
  })

  it("renders metrics on BoardUI stat cards with a toned delta chip and no empty chip", () => {
    const html = render({
      kind: "metrics",
      title: "Build",
      items: [
        { label: "Tests", value: "512", delta: "+12", tone: "success" },
        { label: "Flakes", value: "0" },
      ],
    })
    expect(html).toContain('data-ui="metrics"')
    expect(html).toContain("bg-stat-card-icon-background")
    expect(html).toContain("+12")
    expect(html).toContain("Flakes")
    expect(html).toContain("bg-status-lime-background")
    expect(html.match(/rounded-md px-1\.5/g)).toHaveLength(1)
  })

  it("renders a table with its columns and rows", () => {
    const html = render({ kind: "table", title: "Checks", columns: ["Check", "Result"], rows: [["typecheck", "pass"], ["lint", "pass"]] })
    expect(html).toContain('data-ui="table"')
    expect(html).toContain("bui-table")
    expect(html).toContain("Check")
    expect(html).toContain("typecheck")
    expect(html.match(/pass/g)).toHaveLength(2)
  })

  it("renders a callout as a BoardUI notification that cannot be dismissed", () => {
    for (const tone of ["neutral", "info", "success", "warning", "danger"] as const) {
      const html = render({ kind: "callout", tone, title: "Heads up", body: "Body text" })
      expect(html).toContain(`data-ui-tone="${tone}"`)
      expect(html).toContain("Heads up")
      expect(html).toContain("Body text")
      expect(html).not.toContain("Dismiss notification")
    }
  })

  it("renders progress on BoardUI agent progress with the owner's completed count", () => {
    const html = render({ kind: "progress", title: "Release", steps: ["Build", "Test", "Ship"], completed: 1 })
    expect(html).toContain('data-ui="progress"')
    expect(html).toContain('data-testid="agent-progress"')
    expect(html).toContain("2 steps left")
    expect(html).toContain("Release")
  })

  function complete(component: Extract<UiComponent, { kind: "questionnaire" }>) {
    renderToStaticMarkup(<GenerativeUi bot={1} component={component} place="host" />)
    const props = mocks.questionnaire.mock.calls.at(-1)?.[0] as { onComplete: (answers: Record<string, { values: string[]; other?: string }>) => void }
    props.onComplete({ scope: { values: ["api"], other: "Docs" }, when: { values: ["now"] } })
  }

  const ANSWERS = { text: "Which parts should change?\nAPI, Docs\n\nWhen should it ship?\nNow", images: [], videos: [], files: [] }

  it("renders a questionnaire and sends the owner's answers back to the agent on completion", () => {
    mocks.sendChat.mockResolvedValue(undefined)
    const component = { kind: "questionnaire", title: "Plan", questions: QUESTIONS } as const
    const html = render(component)
    expect(html).toContain('data-ui="questionnaire"')
    expect(html).toContain("Which parts should change?")
    complete(component)
    expect(mocks.sendChat).toHaveBeenCalledWith("host", 1, ANSWERS)
    expect(mocks.queueChat).not.toHaveBeenCalled()
  })

  it("queues the answers when the agent is still replying", () => {
    mocks.isChatBusy.mockReturnValue(true)
    mocks.queueChat.mockResolvedValue(undefined)
    chatsStore.set(new Map([[botKey("host", 1), { messages: [], live: [], status: "streaming", error: null, queue: [], side: [], stale: false }]]))
    complete({ kind: "questionnaire", questions: QUESTIONS })
    expect(mocks.queueChat).toHaveBeenCalledWith("host", 1, ANSWERS, false)
    expect(mocks.sendChat).not.toHaveBeenCalled()
  })

  it("shows a questionnaire the owner already answered as read-only on every device", () => {
    const component = { kind: "questionnaire", title: "Plan", questions: QUESTIONS } as const
    const asked: MessageDto = { role: "assistant", parts: [{ type: "ui", component }], sentAtMs: 1 }
    const reply: MessageDto = { role: "user", parts: [{ type: "text", text: "API" }], sentAtMs: 2 }
    chatsStore.set(new Map([[botKey("host", 1), { messages: [asked], live: null, status: "idle", error: null, queue: [], side: [], stale: false }]]))
    expect(render(component)).toContain("Which parts should change?")
    chatsStore.set(new Map([[botKey("host", 1), { messages: [asked, reply], live: null, status: "idle", error: null, queue: [], side: [], stale: false }]]))
    const html = render(component)
    expect(html).toContain("Your answers went back to the agent.")
    expect(html).not.toContain("Which parts should change?")
  })

  it("writes an unanswered question explicitly", () => {
    expect(answersText(QUESTIONS, { scope: { values: [] } })).toBe("Which parts should change?\n(no answer)\n\nWhen should it ship?\n(no answer)")
  })

  it("keeps charts, weather and maps behind lazy chunks with a loading frame", () => {
    expect(render({ kind: "chart", chart: "area", labels: ["Mon"], series: [{ label: "Runs", values: [1] }] })).toMatch(/data-ui="chart" data-ui-loading=""/)
    expect(
      render({
        kind: "places_map",
        places: [{ name: "Cafe", lat: 59.9, lng: 10.7 }],
      }),
    ).toMatch(/data-ui="places_map" data-ui-loading=""/)
  })

  it("renders each chart kind on its BoardUI chart card", () => {
    const labels = ["Mon", "Tue", "Wed"]
    const area = renderToStaticMarkup(
      <GenerativeUiChart kind="chart" chart="area" labels={labels} series={[{ label: "Runs", values: [1, 3, 2] }, { label: "Fails", values: [0, 1, 0] }]} title="Runs" />,
    )
    expect(area).toContain("Runs")
    expect(area).toContain("Fails")
    const bar = renderToStaticMarkup(<GenerativeUiChart kind="chart" chart="bar" labels={labels} series={[{ label: "Minutes", values: [4, 2, 5] }]} title="Build time" />)
    expect(bar).toContain("Build time")
    expect(bar).toContain("Minutes")
    const ranked = renderToStaticMarkup(<GenerativeUiChart kind="chart" chart="ranked" labels={labels} series={[{ label: "Visits", values: [10, 30, 20] }]} title="Top days" />)
    expect(ranked).toContain("Top days")
    expect(ranked.indexOf("Tue")).toBeLessThan(ranked.indexOf("Wed"))
  })

  it("renders the weather card with the agent's forecast", () => {
    const html = renderToStaticMarkup(
      <GenerativeUiWeather
        forecast={{
          sky: "rain",
          place: "Oslo, Grünerløkka",
          time: "Monday 09:00",
          temperature: 3,
          summary: "Light rain",
          high: 5,
          low: 1,
          precipitation: 80,
          humidity: 91,
          wind: 14,
          days: [{ day: "Mon", name: "Monday", condition: "rain", high: 5, low: 1 }],
          hours: [
            { hour: 0, temperature: 2, precipitation: 40, wind: 10 },
            { hour: 12, temperature: 4, precipitation: 80, wind: 14 },
          ],
        }}
        kind="weather"
      />,
    )
    expect(html).toContain("Oslo, Grünerløkka")
    expect(html).toContain("Light rain")
    expect(html).not.toContain("London")
  })

  it("renders a widget card lazily from its slug, title and size", () => {
    const html = render({ kind: "widget", slug: "pickleball", title: "Pickleball", size: "small" })
    expect(html).toContain('data-ui="widget"')
    expect(html).toContain("data-ui-loading")
  })
})
