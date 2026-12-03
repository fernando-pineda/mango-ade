import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { buildBotAttachmentUrl, storedMessageToUi, type BotUIMessage } from "./chunks"
import { filePartsOf, imagePartsOf, UserMessageContent, videoPartsOf } from "./user-message-content"

function userMessage(parts: BotUIMessage["parts"]): BotUIMessage {
  return { id: "u1", role: "user", parts }
}

describe("UserMessageContent file chips", () => {
  it("splits file parts into images, videos and files by supported mime", () => {
    const message = userMessage([
      { type: "file", mediaType: "image/png", filename: "shot.png", url: "data:image/png;base64,AQID" },
      { type: "file", mediaType: "video/mp4", filename: "clip.mp4", url: "data:video/mp4;base64,BAUG" },
      { type: "file", mediaType: "application/pdf", filename: "doc.pdf", url: "data:application/pdf;base64,JVBERg==" },
      { type: "file", mediaType: "image/heic", filename: "photo.heic", url: "data:image/heic;base64,AAAA" },
      { type: "text", text: "read these" },
    ])
    expect(imagePartsOf(message).map((part) => part.filename)).toEqual(["shot.png"])
    expect(videoPartsOf(message).map((part) => part.filename)).toEqual(["clip.mp4"])
    expect(filePartsOf(message).map((part) => part.filename)).toEqual(["doc.pdf", "photo.heic"])
  })

  it("renders file chips with name, size and type badge on desktop and mobile without raw URLs", () => {
    const stored = storedMessageToUi(
      {
        role: "user",
        sentAtMs: 1,
        parts: [
          {
            type: "file",
            mimeType: "application/pdf",
            name: "report.pdf",
            size: 2048,
            attachmentId: "1700000000000-0-report.pdf",
            place: "local",
            bot: 3,
          },
          {
            type: "file",
            mimeType: "text/markdown",
            name: "notes.md",
            size: 35,
            attachmentId: "1700000000000-1-notes.md",
            place: "local",
            bot: 3,
          },
          { type: "text", text: "what does page 1 say?" },
        ],
      },
      "stored-0",
    )

    for (const tone of ["desktop", "mobile"] as const) {
      const html = renderToStaticMarkup(<UserMessageContent message={stored} tone={tone} />)
      expect(html).toContain('data-user-file=""')
      expect((html.match(/data-user-file=""/g) ?? []).length).toBe(2)
      expect(html).toContain("report.pdf")
      expect(html).toContain("notes.md")
      expect(html).toContain("2.0 KB")
      expect(html).toContain("PDF")
      expect(html).toContain("MD")
      expect(html).toContain("what does page 1 say?")
      expect(html).not.toContain("mango-bot-attachment://")
      expect(html).not.toContain("data:application/pdf")
    }
  })

  it("keeps rendering inline data-url file parts as chips", () => {
    const message = userMessage([
      { type: "file", mediaType: "application/zip", filename: "bundle.zip", url: "data:application/zip;base64,UEsDBA==" },
      { type: "text", text: "unzip this" },
    ])
    const html = renderToStaticMarkup(<UserMessageContent message={message} tone="desktop" />)
    expect(html).toContain('data-user-file=""')
    expect(html).toContain("bundle.zip")
    expect(html).toContain("ZIP")
    expect(html).not.toContain("data:application/zip")
  })

  it("builds attachment URLs that parse back to place, bot, id and size and shows the size", () => {
    const url = buildBotAttachmentUrl({ place: "host", bot: 9, attachmentId: "1-0-a b.pdf", size: 12 })
    const html = renderToStaticMarkup(
      <UserMessageContent
        message={userMessage([
          { type: "file", mediaType: "application/pdf", filename: "a b.pdf", url },
        ])}
        tone="mobile"
      />,
    )
    expect(html).toContain("a b.pdf")
    expect(html).toContain("12 B")
    expect(html).not.toContain("mango-bot-attachment://")
  })
})
