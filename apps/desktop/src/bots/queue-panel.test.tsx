import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { BotQueuePanel } from "./queue-panel"
import type { BotQueueItem } from "./queue"

function item(files: BotQueueItem["files"], text = ""): BotQueueItem {
  return { id: "q1", text, files, queuedAtMs: 1 }
}

const png = { type: "file" as const, mediaType: "image/png", filename: "shot.png", url: "data:image/png;base64,AQID" }
const mp4 = { type: "file" as const, mediaType: "video/mp4", filename: "clip.mp4", url: "data:video/mp4;base64,BAUG" }
const pdf = { type: "file" as const, mediaType: "application/pdf", filename: "doc.pdf", url: "data:application/pdf;base64,JVBERg==" }

describe("BotQueuePanel attachment labels", () => {
  it("counts images, videos and files separately", () => {
    const html = renderToStaticMarkup(
      <BotQueuePanel
        queue={{ paused: false, items: [item([png, mp4, pdf])] }}
        onPause={() => {}}
        onResume={() => {}}
        onClear={() => {}}
        onRemoveItem={() => {}}
      />,
    )
    expect(html).toContain("1 image, 1 video, 1 file")
  })

  it("summarizes a file-only item with its name and a file label without media", () => {
    const named = renderToStaticMarkup(
      <BotQueuePanel
        queue={{ paused: false, items: [item([pdf])] }}
        onPause={() => {}}
        onResume={() => {}}
        onClear={() => {}}
        onRemoveItem={() => {}}
      />,
    )
    expect(named).toContain("doc.pdf")

    const unnamed = renderToStaticMarkup(
      <BotQueuePanel
        queue={{ paused: false, items: [item([{ ...pdf, filename: undefined }])] }}
        onPause={() => {}}
        onResume={() => {}}
        onClear={() => {}}
        onRemoveItem={() => {}}
      />,
    )
    expect(unnamed).toContain("File attachment")
    expect(unnamed).not.toContain("Image attachment")
  })

  it("labels mixed counts", () => {
    const html = renderToStaticMarkup(
      <BotQueuePanel
        queue={{ paused: false, items: [item([png, pdf, { ...pdf, filename: "b.pdf", url: "data:application/pdf;base64,AA==" }])] }}
        onPause={() => {}}
        onResume={() => {}}
        onClear={() => {}}
        onRemoveItem={() => {}}
      />,
    )
    expect(html).toContain("1 image, 2 files")
  })
})
