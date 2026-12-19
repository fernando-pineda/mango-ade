import { describe, expect, it } from "vitest"

import { buildReview } from "@/design/deliver"
import { sampleComment, sampleJourney } from "@/design/fixture"
import type { Journey } from "@/design/types"

import { parseReviewMessage, reviewMessageText, stemNode, type ReviewMessage } from "./design-review-message"

function wideJourney(count: number): Journey {
  const journey = sampleJourney()
  const ids = Array.from({ length: count }, (_, index) => `s${String(index)}`)
  return {
    ...journey,
    screens: Object.fromEntries(ids.map((id) => [id, { title: id, platform: null, historical: false, versionLabel: null, variants: { light: { assetId: `x-${id}`, mime: "image/png", width: 390, height: 844, sha256: id }, dark: null } }])),
    graph: { ...journey.graph, nodes: ids.map((id, index) => ({ id, kind: "screen" as const, title: id, subtitle: null, x: index * 220, y: 0, width: 200, height: 487, state: null, screen: id })), edges: [] },
    branches: [],
  }
}

describe("design review message", () => {
  it("parses the legacy single pinned comment", () => {
    const parsed = parseReviewMessage(buildReview(sampleJourney(), [sampleComment({ body: "Make it\n\nlarger" })], "dark").text)
    expect(parsed?.batch).toBe(false)
    expect(parsed?.journey).toEqual({ id: 7, title: "Sign in" })
    expect(parsed?.comments).toEqual([
      { number: 1, id: 11, theme: "dark", frames: [{ nodeId: "welcome", title: "welcome" }], pin: { nodeId: "welcome", title: "welcome", xPct: 42, yPct: 80 }, body: "Make it\n\nlarger", shotNode: "welcome", shotStem: null, capped: false },
    ])
  })

  it("parses a legacy bulk comment and the frames that had no capture", () => {
    const journey = wideJourney(9)
    const comment = sampleComment({ pin: null, targetNodeIds: journey.graph.nodes.map((node) => node.id) })
    const parsed = parseReviewMessage(buildReview(journey, [comment], "light").text)
    expect(parsed?.comments[0]?.frames).toHaveLength(9)
    expect(parsed?.comments[0]?.shotNode).toBe("s0")
    expect([parsed?.attached, parsed?.total]).toEqual([8, 9])
  })

  it("marks a legacy pinned comment without capture as capped", () => {
    const message: ReviewMessage = {
      journey: { id: 7, title: "Sign in" },
      comments: [{ number: 4, id: 14, theme: "light", frames: [{ nodeId: "email", title: "Email" }], pin: { nodeId: "email", title: "Email", xPct: 10, yPct: 20 }, body: "No shot" }],
      attached: [],
      notAttached: [{ nodeId: "email", title: "Email", theme: "light", comments: [4] }],
    }
    const comment = parseReviewMessage(reviewMessageText(message))?.comments[0]
    expect([comment?.shotNode, comment?.capped]).toEqual([null, true])
  })

  it("parses a batch, mapping every comment to its attached image and flagging the ones past the cap", () => {
    const journey = wideJourney(10)
    const comments = journey.graph.nodes.map((node, index) => sampleComment({ id: 20 + index, number: index + 1, pin: null, targetNodeIds: [node.id], body: `Note ${String(index + 1)}` }))
    const parsed = parseReviewMessage(buildReview(journey, comments, "light").text)
    expect(parsed?.batch).toBe(true)
    expect([parsed?.attached, parsed?.total, parsed?.comments.length]).toEqual([8, 10, 10])
    expect(parsed?.comments[0]).toMatchObject({ number: 1, id: 20, body: "Note 1", shotNode: "s0", shotStem: "s0-light", capped: false })
    expect(parsed?.comments[7]).toMatchObject({ shotNode: "s7", shotStem: "s7-light", capped: false })
    expect(parsed?.comments[8]).toMatchObject({ number: 9, shotNode: null, shotStem: null, capped: true })
    expect(parsed?.comments[9]).toMatchObject({ number: 10, body: "Note 10", capped: true })
  })

  it("maps two comments on the same capture to one image and keeps pins and themes", () => {
    const comments = [sampleComment({ id: 11, number: 1 }), sampleComment({ id: 13, number: 3, pin: { nodeId: "welcome", xPct: 10.4, yPct: 90, theme: "dark" }, body: 'Say "hi"\nthen "bye"' })]
    const parsed = parseReviewMessage(buildReview(sampleJourney(), comments, "light").text)
    expect(parsed?.comments.map((comment) => [comment.number, comment.shotStem, comment.pin?.xPct])).toEqual([
      [1, "welcome-dark", 42],
      [3, "welcome-dark", 10],
    ])
    expect(parsed?.comments[1]?.body).toBe('Say "hi"\nthen "bye"')
  })

  it("returns null for ordinary messages, partial quotes and broken batches", () => {
    const text = buildReview(sampleJourney(), [sampleComment(), sampleComment({ id: 12, number: 2 })], "light").text
    expect(parseReviewMessage("Please make the button larger")).toBeNull()
    expect(parseReviewMessage(text.slice(0, text.indexOf("The attached screenshots")))).toBeNull()
    expect(parseReviewMessage(text.replace("(2 comments)", "(3 comments)"))).toBeNull()
    expect(parseReviewMessage(`Quoting: ${text}`)).toBeNull()
    expect(parseReviewMessage(text.replace("Comment #2 (comment 12)", "Comment two"))).toBeNull()
  })

  it("reads the frame out of an image file name", () => {
    expect(stemNode("welcome-dark.png")).toBe("welcome")
    expect(stemNode("a-b-light.jpg")).toBe("a-b")
    expect(stemNode("photo.png")).toBeNull()
    expect(stemNode(undefined)).toBeNull()
  })
})
