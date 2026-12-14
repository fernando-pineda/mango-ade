import { Dialog } from "@base-ui/react/dialog"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("./user-message", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./user-message")>()),
  useCopied: vi.fn((): { copied: boolean; copy: () => void } => ({ copied: false, copy: () => undefined })),
}))

vi.mock("./ipc", () => ({
  botAttachmentRange: vi.fn(),
  botGallery: vi.fn(),
  rateBotGeneration: vi.fn(),
  deleteBotGeneration: vi.fn(),
}))

import { applyChunk, removedGeneration, REMOVED_GENERATION, updateGenerations, withFeedback } from "./chat-model"
import { applyGeneration, applyGenerationRemoved, chatsStore, EMPTY_CHAT } from "./chat-store"
import { imageFileName, regeneratePrompt } from "./generation-actions"
import { dropFromGallery, galleriesStore, loadGallery, upsertGallery } from "./generations"
import { ImageGenerationFrame } from "./image-generation-frame"
import { ImageLightboxContent, ImageLightboxHeader, promptToCopy } from "./image-generation-ui"
import { capabilityNote, distribute, ImageGallery } from "./image-gallery"
import { botGallery, rateBotGeneration, type GenerationDto, type MessageDto, type Provider } from "./ipc"
import { botKey } from "./store"
import { useCopied } from "./user-message"

const PLACE = "host"
const OWNER = { place: PLACE, bot: 1 }

function generation(id: number, patch: Partial<GenerationDto> = {}): GenerationDto {
  return { id, prompt: `a red apple ${String(id)}`, tool: "image tool", status: "done", image: { attachmentId: `${String(id)}-0-image.png`, mimeType: "image/png", size: 68, width: 1, height: 2 }, startedAtMs: 1, finishedAtMs: 2, ...patch }
}

function provider(imageGeneration: boolean): Provider {
  return { id: "demo", label: "Demo", status: { state: "ready" }, imageGeneration }
}

describe("generation parts", () => {
  it("appends a generation chunk once and replaces it by id as it progresses", () => {
    const started = applyChunk([{ type: "text", text: "On it" }], { type: "generation", generation: generation(4, { status: "generating" }) })
    const done = applyChunk(started, { type: "generation", generation: generation(4) })
    expect(done).toEqual([{ type: "text", text: "On it" }, { type: "generation", generation: generation(4) }])
  })

  it("updates only the messages that hold the generation and keeps the array when none do", () => {
    const messages: MessageDto[] = [
      { role: "user", parts: [{ type: "text", text: "draw" }], sentAtMs: 1 },
      { role: "assistant", parts: [{ type: "generation", generation: generation(4) }], sentAtMs: 2 },
    ]
    expect(updateGenerations(messages, 9, removedGeneration)).toBe(messages)
    const updated = updateGenerations(messages, 4, (item) => withFeedback(item, "good"))
    expect(updated[0]).toBe(messages[0])
    expect(updated[1]?.parts[0]).toEqual({ type: "generation", generation: { ...generation(4), feedback: "good" } })
    expect(withFeedback({ ...generation(4), feedback: "bad" }, null)).toEqual(generation(4))
    const removed = removedGeneration({ ...generation(4), feedback: "good" })
    expect(removed).toEqual({ ...generation(4), status: "failed", error: REMOVED_GENERATION, image: undefined, feedback: undefined })
    expect("image" in removed).toBe(false)
  })
})

describe("gallery store", () => {
  beforeEach(() => {
    galleriesStore.set(new Map())
    chatsStore.set(new Map())
    vi.mocked(botGallery).mockReset()
    vi.mocked(rateBotGeneration).mockReset()
  })

  it("loads newest first, merges live generations and drops removed ones", async () => {
    upsertGallery(PLACE, 1, generation(1))
    expect(galleriesStore.get().size).toBe(0)
    vi.mocked(botGallery).mockResolvedValue([generation(1), generation(3)])
    await loadGallery(PLACE, 1)
    upsertGallery(PLACE, 1, generation(2))
    upsertGallery(PLACE, 1, generation(3, { feedback: "bad" }))
    expect(galleriesStore.get().get(botKey(PLACE, 1))?.items.map((item) => [item.id, item.feedback])).toEqual([
      [3, "bad"],
      [2, undefined],
      [1, undefined],
    ])
    dropFromGallery(PLACE, 1, 2)
    expect(galleriesStore.get().get(botKey(PLACE, 1))?.items.map((item) => item.id)).toEqual([3, 1])
  })

  it("keeps a failed load visible as an error", async () => {
    vi.mocked(botGallery).mockRejectedValue(new Error("offline"))
    await loadGallery(PLACE, 1)
    expect(galleriesStore.get().get(botKey(PLACE, 1))).toEqual({ items: [], status: "error", error: "Error: offline" })
  })

  it("applies live generations and removals to the open chat and the gallery together", async () => {
    vi.mocked(botGallery).mockResolvedValue([generation(5, { status: "generating", image: undefined })])
    await loadGallery(PLACE, 1)
    chatsStore.set(
      new Map([[botKey(PLACE, 1), { ...EMPTY_CHAT, status: "idle", messages: [{ role: "assistant", parts: [{ type: "generation", generation: generation(5, { status: "generating", image: undefined }) }], sentAtMs: 1 }] }]]),
    )
    applyGeneration(PLACE, 1, generation(5))
    expect(chatsStore.get().get(botKey(PLACE, 1))?.messages[0]?.parts[0]).toEqual({ type: "generation", generation: generation(5) })
    expect(galleriesStore.get().get(botKey(PLACE, 1))?.items[0]).toEqual(generation(5))
    applyGenerationRemoved(PLACE, 1, 5)
    expect(galleriesStore.get().get(botKey(PLACE, 1))?.items).toEqual([])
    const part = chatsStore.get().get(botKey(PLACE, 1))?.messages[0]?.parts[0]
    expect(part?.type === "generation" ? [part.generation.status, part.generation.error] : null).toEqual(["failed", REMOVED_GENERATION])
  })
})

describe("gallery layout and copy", () => {
  it("balances the masonry by the stored aspect ratio and keeps the newest first", () => {
    const lanes = distribute([generation(4, { image: { attachmentId: "a", mimeType: "image/png", size: 1, width: 1, height: 3 } }), generation(3), generation(2), generation(1)], 2)
    expect(lanes.map((lane) => lane.map((placed) => placed.generation.id))).toEqual([[4, 1], [3, 2]])
    expect(distribute([], 3)).toEqual([[], [], []])
  })

  it("states the real capability of the agent's CLI", () => {
    expect(capabilityNote(provider(true))).toBe("Demo ships an image tool; whether it works depends on its account and models.")
    expect(capabilityNote(provider(false))).toBe("Demo has no built-in image tool; it can use image tools from its MCP servers.")
    expect(capabilityNote(undefined)).toBe("Images this agent makes with its tools land here.")
  })

  it("names downloads after the prompt with the real extension", () => {
    expect(imageFileName(generation(1, { prompt: "A Red Apple, on white!" }))).toBe("a-red-apple-on-white.png")
    expect(imageFileName(generation(1, { prompt: "", image: { attachmentId: "a", mimeType: "image/jpeg", size: 1, width: 1, height: 1 } }))).toBe("image.jpg")
    expect(regeneratePrompt(generation(1))).toBe("Generate a new take on this image: a red apple 1")
  })
})

describe("ImageGenerationFrame", () => {
  it("shows a live frame with elapsed time while the image is generating", () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000_000)
    const html = renderToStaticMarkup(<ImageGenerationFrame generation={generation(1, { status: "generating", image: undefined, startedAtMs: 996_800 })} owner={OWNER} />)
    const ahead = renderToStaticMarkup(<ImageGenerationFrame generation={generation(2, { status: "generating", image: undefined, startedAtMs: 1_005_000 })} owner={OWNER} />)
    vi.useRealTimers()
    expect(ahead).toMatch(/data-generation-elapsed="">0s</)
    expect(html).toContain('data-generation-status="generating"')
    expect(html).toContain("Generating image")
    expect(html).toContain("image-generation-wave")
    expect(html).toMatch(/data-generation-elapsed="">3s</)
    expect(html).not.toContain("data-generation-actions")
  })

  it("offers feedback, copy, download, full size and regenerate once the image is done", () => {
    const html = renderToStaticMarkup(<ImageGenerationFrame generation={generation(1, { feedback: "good" })} owner={OWNER} />)
    expect(html).toContain("Image generated")
    expect(html).toContain("aspect-ratio:0.5")
    for (const label of ["Good image", "Bad image", "Copy prompt", "Download", "Open full size", "Regenerate"]) expect(html).toContain(`aria-label="${label}"`)
    expect(html).toContain('aria-pressed="true"')
  })

  it("says why an image failed and offers to try again", () => {
    const html = renderToStaticMarkup(<ImageGenerationFrame generation={generation(1, { status: "failed", image: undefined, error: "the image did not come back in this reply" })} owner={OWNER} />)
    expect(html).toContain("Image not generated")
    expect(html).toContain("the image did not come back in this reply")
    expect(html).toContain('aria-label="Try again"')
    expect(html).not.toContain('aria-label="Download"')
  })
})

describe("ImageLightboxContent", () => {
  const long = generation(1, { prompt: "a lighthouse ".repeat(200), revisedPrompt: "a revised lighthouse ".repeat(50) })

  it("keeps the image at its full aspect-ratio size without showing the prompt", () => {
    const html = renderToStaticMarkup(<ImageLightboxContent generation={long} owner={OWNER} />)
    expect(html).toMatch(/<div class="[^"]*\bshrink-0\b[^"]*" style="aspect-ratio:0.5;/)
    expect(html).toMatch(/<div class="[^"]*\boverflow-y-auto\b[^"]*" data-generation-lightbox="">/)
    expect(html).not.toMatch(/<p[\s>]/)
    expect(html).not.toContain("Revised:")
  })

  it("keeps the other actions at the bottom without a second copy prompt button", () => {
    const html = renderToStaticMarkup(<ImageLightboxContent deletable generation={long} owner={OWNER} />)
    for (const label of ["Good image", "Bad image", "Download", "Regenerate", "Delete"]) expect(html).toContain(`aria-label="${label}"`)
    expect(html).not.toContain("Copy prompt")
  })
})

describe("ImageLightboxHeader", () => {
  it("shows a Copy prompt button next to the close button when there is a prompt", () => {
    const html = renderToStaticMarkup(<Dialog.Root open><ImageLightboxHeader generation={generation(1)} /></Dialog.Root>)
    expect(html).toMatch(/<h2[^>]*>Image<\/h2>/)
    expect(html).toMatch(/<button[^>]*>.*Copy prompt<\/span><\/button>/)
    expect(html).toContain('aria-label="Close"')
  })

  it("omits Copy prompt when the prompt is empty", () => {
    const html = renderToStaticMarkup(<Dialog.Root open><ImageLightboxHeader generation={generation(1, { prompt: "" })} /></Dialog.Root>)
    expect(html).not.toContain("Copy prompt")
    expect(html).toContain('aria-label="Close"')
  })

  it("copies the revised prompt when there is one and the prompt otherwise", () => {
    expect(promptToCopy(generation(1, { revisedPrompt: "a revised apple" }))).toBe("a revised apple")
    expect(promptToCopy(generation(1))).toBe("a red apple 1")
    vi.mocked(useCopied).mockClear()
    renderToStaticMarkup(<Dialog.Root open><ImageLightboxHeader generation={generation(1, { revisedPrompt: "a revised apple" })} /></Dialog.Root>)
    expect(useCopied).toHaveBeenCalledWith("a revised apple")
  })

  it("flips to Copied once the prompt is on the clipboard", () => {
    vi.mocked(useCopied).mockReturnValueOnce({ copied: true, copy: () => undefined })
    expect(renderToStaticMarkup(<Dialog.Root open><ImageLightboxHeader generation={generation(1)} /></Dialog.Root>)).toContain("Copied")
  })
})

describe("ImageGallery", () => {
  beforeEach(() => {
    galleriesStore.set(new Map())
  })

  it("shows the empty state with the prompt box and the capability note", () => {
    galleriesStore.set(new Map([[botKey(PLACE, 1), { items: [], status: "ready", error: null }]]))
    const html = renderToStaticMarkup(<ImageGallery columns={2} owner={OWNER} provider={provider(false)} onClose={() => undefined} />)
    expect(html).toContain('placeholder="Describe an image"')
    expect(html).toContain("data-image-gallery-empty")
    expect(html).toContain("has no built-in image tool")
  })

  it("lays out every generation in the requested number of columns", () => {
    galleriesStore.set(new Map([[botKey(PLACE, 1), { items: [generation(3), generation(2, { status: "generating", image: undefined }), generation(1, { status: "failed", image: undefined, error: "lost" })], status: "ready", error: null }]]))
    const html = renderToStaticMarkup(<ImageGallery columns={3} owner={OWNER} provider={provider(true)} onClose={() => undefined} />)
    expect(html.match(/data-gallery-tile=/g)).toHaveLength(3)
    expect(html).toContain('data-gallery-tile="generating"')
    expect(html).toContain("Images<span")
    expect(html).toContain(" · 3")
  })
})
