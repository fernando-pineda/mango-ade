export type ReviewTheme = "light" | "dark"
export type ReviewFrame = { nodeId: string; title: string }
export type ReviewPin = ReviewFrame & { xPct: number; yPct: number }
export type ReviewComment = { number: number; id: number; theme: ReviewTheme; frames: ReviewFrame[]; pin: ReviewPin | null; body: string }
export type ReviewShot = ReviewFrame & { theme: ReviewTheme; comments: number[] }
export type AttachedShot = ReviewShot & { file: string }
export type ReviewMessage = { journey: { id: number; title: string }; comments: ReviewComment[]; attached: AttachedShot[]; notAttached: ReviewShot[] }
export type ParsedComment = ReviewComment & { shotNode: string | null; shotStem: string | null; capped: boolean }
export type ParsedReview = { journey: { id: number; title: string }; batch: boolean; comments: ParsedComment[]; attached: number; total: number }

export const MAX_IMAGES = 8

const CLOSING = "The attached screenshots show the frames as the owner saw them."
const SINGLE_HEAD = /^Mango Design review comment #(\d+) on journey "(.*)" \(journey (\d+), comment (\d+)\)\.$/
const BATCH_HEAD = /^Mango Design review updates \((\d+) comments\) on journey "(.*)" \(journey (\d+)\)\.$/
const COMMENT_HEAD = /^Comment #(\d+) \(comment (\d+)\)$/
const PIN_LINE = /^Frame: "(.*)" \(node (\S+)\), pin at x (-?\d+)%, y (-?\d+)% of the screenshot, (light|dark) theme\.$/
const FRAMES_LINE = /^Frames \((\d+), (light|dark) theme\):$/
const FRAME_ITEM = /^- "(.*)" \(node (\S+)\)$/
const SHOT_LABEL = '"(.*)" \\(node (\\S+), (light|dark) theme\\) -> comments? (#\\d+(?:, #\\d+)*)'
const ATTACHED_LINE = new RegExp(`^\\d+\\. (\\S+) — ${SHOT_LABEL}$`)
const NOT_ATTACHED_LINE = new RegExp(`^- ${SHOT_LABEL}$`)
const MISSING_LINE = /\n\nScreenshots are attached for the first \d+ captures only; \d+ more frames have none: (.*)\.$/
const STEM = /^(.*)-(?:light|dark)$/

type Frames = { frames: ReviewFrame[]; pin: ReviewPin | null; theme: ReviewTheme; next: number }

function theme(value: string | undefined): ReviewTheme {
  return value === "dark" ? "dark" : "light"
}

function percent(value: number): string {
  return `${String(Math.round(value))}%`
}

function frameLines(comment: ReviewComment): string[] {
  if (comment.pin !== null) {
    return [`Frame: "${comment.pin.title}" (node ${comment.pin.nodeId}), pin at x ${percent(comment.pin.xPct)}, y ${percent(comment.pin.yPct)} of the screenshot, ${comment.theme} theme.`]
  }
  return [`Frames (${String(comment.frames.length)}, ${comment.theme} theme):`, ...comment.frames.map((frame) => `- "${frame.title}" (node ${frame.nodeId})`)]
}

function shotLabel(shot: ReviewShot): string {
  const numbers = shot.comments.map((number) => `#${String(number)}`).join(", ")
  return `"${shot.title}" (node ${shot.nodeId}, ${shot.theme} theme) -> comment${shot.comments.length === 1 ? "" : "s"} ${numbers}`
}

function singleMessage(message: ReviewMessage, comment: ReviewComment): string {
  const journey = String(message.journey.id)
  const lines = [`Mango Design review comment #${String(comment.number)} on journey "${message.journey.title}" (journey ${journey}, comment ${String(comment.id)}).`, ...frameLines(comment), "", comment.body, ""]
  if (message.notAttached.length > 0) {
    lines.push(`Screenshots are attached for the first ${String(MAX_IMAGES)} captures only; ${String(message.notAttached.length)} more frames have none: ${message.notAttached.map((shot) => shot.nodeId).join(", ")}.`, "")
  }
  lines.push(
    `${CLOSING} Change the real UI, re-capture the changed screens, publish them with design_update_journey {"journey": ${journey}} and then resolve it with design_resolve_comment {"journey": ${journey}, "comment": ${String(comment.id)}} (or reply with design_reply_comment if something is unclear).`,
  )
  return lines.join("\n")
}

function batchMessage(message: ReviewMessage): string {
  const journey = String(message.journey.id)
  const lines = [`Mango Design review updates (${String(message.comments.length)} comments) on journey "${message.journey.title}" (journey ${journey}).`, ""]
  if (message.attached.length > 0) {
    lines.push("Attached images:", ...message.attached.map((shot, index) => `${String(index + 1)}. ${shot.file} — ${shotLabel(shot)}`), "")
  }
  if (message.notAttached.length > 0) {
    lines.push(`Not attached (${String(MAX_IMAGES)}-image cap):`, ...message.notAttached.map((shot) => `- ${shotLabel(shot)}`), "")
  }
  for (const comment of message.comments) lines.push(`Comment #${String(comment.number)} (comment ${String(comment.id)})`, ...frameLines(comment), "", comment.body, "")
  lines.push(
    `${CLOSING} Change the real UI for every comment, re-capture the changed screens, publish them with design_update_journey {"journey": ${journey}} and then resolve each comment with design_resolve_comment {"journey": ${journey}, "comment": <comment id>} using the comment ids above (or reply with design_reply_comment if something is unclear).`,
  )
  return lines.join("\n")
}

export function reviewMessageText(message: ReviewMessage): string {
  const [only] = message.comments
  return message.comments.length === 1 && only !== undefined ? singleMessage(message, only) : batchMessage(message)
}

function parseFrames(lines: readonly string[], start: number): Frames | null {
  const first = lines[start] ?? ""
  const pin = PIN_LINE.exec(first)
  if (pin !== null) {
    const frame = { nodeId: pin[2] ?? "", title: pin[1] ?? "" }
    return { frames: [frame], pin: { ...frame, xPct: Number(pin[3]), yPct: Number(pin[4]) }, theme: theme(pin[5]), next: start + 1 }
  }
  const head = FRAMES_LINE.exec(first)
  if (head === null) return null
  const count = Number(head[1])
  const frames = lines.slice(start + 1, start + 1 + count).flatMap((line) => {
    const item = FRAME_ITEM.exec(line)
    return item === null ? [] : [{ nodeId: item[2] ?? "", title: item[1] ?? "" }]
  })
  return frames.length === count ? { frames, pin: null, theme: theme(head[2]), next: start + 1 + count } : null
}

function parseComment(lines: readonly string[], ids: readonly [number, number] | null, start: number, end: number): ReviewComment | null {
  const frames = parseFrames(lines, start)
  if (ids === null || frames === null || lines[frames.next] !== "" || end <= frames.next + 1) return null
  return { number: ids[0], id: ids[1], theme: frames.theme, frames: frames.frames, pin: frames.pin, body: lines.slice(frames.next + 1, end).join("\n") }
}

function primaryNode(comment: ReviewComment): string | undefined {
  return comment.pin?.nodeId ?? comment.frames[0]?.nodeId
}

export function stemOf(file: string): string {
  const dot = file.lastIndexOf(".")
  return dot > 0 ? file.slice(0, dot) : file
}

export function stemNode(name: string | undefined): string | null {
  return name === undefined ? null : (STEM.exec(stemOf(name))?.[1] ?? null)
}

function shotOf(match: RegExpExecArray, offset: number): ReviewShot {
  return { title: match[offset] ?? "", nodeId: match[offset + 1] ?? "", theme: theme(match[offset + 2]), comments: (match[offset + 3] ?? "").split(", ").map((item) => Number(item.slice(1))) }
}

function parseLegend(lines: readonly string[]): { attached: AttachedShot[]; notAttached: ReviewShot[] } | null {
  const attached: AttachedShot[] = []
  const notAttached: ReviewShot[] = []
  for (const line of lines) {
    const hit = ATTACHED_LINE.exec(line)
    const miss = NOT_ATTACHED_LINE.exec(line)
    if (hit !== null) attached.push({ ...shotOf(hit, 2), file: hit[1] ?? "" })
    else if (miss !== null) notAttached.push(shotOf(miss, 1))
    else if (line !== "" && line !== "Attached images:" && !line.startsWith("Not attached (")) return null
  }
  return { attached, notAttached }
}

function parseSingle(head: RegExpExecArray, lines: readonly string[], missing: readonly string[]): ParsedReview | null {
  const comment = parseComment(lines, [Number(head[1]), Number(head[4])], 1, lines.length)
  if (comment === null) return null
  const shown = comment.frames.filter((frame) => !missing.includes(frame.nodeId))
  const shot = comment.pin === null ? shown[0] : shown.find((frame) => frame.nodeId === comment.pin?.nodeId)
  return {
    journey: { id: Number(head[3]), title: head[2] ?? "" },
    batch: false,
    comments: [{ ...comment, shotNode: shot?.nodeId ?? null, shotStem: null, capped: shot === undefined && missing.length > 0 }],
    attached: shown.length,
    total: comment.frames.length,
  }
}

function parseBatch(head: RegExpExecArray, lines: readonly string[]): ParsedReview | null {
  const heads = lines.flatMap((line, index) => (COMMENT_HEAD.test(line) ? [index] : []))
  const [first] = heads
  if (first === undefined || heads.length !== Number(head[1])) return null
  const legend = parseLegend(lines.slice(1, first))
  if (legend === null) return null
  const comments = heads.map((index, position) => {
    const next = heads[position + 1]
    const match = COMMENT_HEAD.exec(lines[index] ?? "")
    return parseComment(lines, match === null ? null : [Number(match[1]), Number(match[2])], index + 1, next === undefined ? lines.length : next - 1)
  })
  if (comments.some((comment) => comment === null)) return null
  return {
    journey: { id: Number(head[3]), title: head[2] ?? "" },
    batch: true,
    comments: comments.flatMap((comment) => (comment === null ? [] : [withShot(comment, legend.attached, legend.notAttached)])),
    attached: legend.attached.length,
    total: legend.attached.length + legend.notAttached.length,
  }
}

function withShot(comment: ReviewComment, attached: readonly AttachedShot[], notAttached: readonly ReviewShot[]): ParsedComment {
  const own = attached.filter((shot) => shot.comments.includes(comment.number))
  const chosen = own.find((shot) => shot.nodeId === primaryNode(comment)) ?? own[0]
  return {
    ...comment,
    shotNode: chosen?.nodeId ?? null,
    shotStem: chosen === undefined ? null : stemOf(chosen.file),
    capped: chosen === undefined && notAttached.some((shot) => shot.comments.includes(comment.number)),
  }
}

export function parseReviewMessage(text: string): ParsedReview | null {
  if (!text.startsWith("Mango Design review ")) return null
  const closing = text.lastIndexOf(`\n\n${CLOSING}`)
  if (closing < 0) return null
  const body = text.slice(0, closing)
  const single = SINGLE_HEAD.exec(body.split("\n", 1)[0] ?? "")
  if (single !== null) {
    const missing = MISSING_LINE.exec(body)
    return parseSingle(single, (missing === null ? body : body.slice(0, missing.index)).split("\n"), missing === null ? [] : (missing[1] ?? "").split(", "))
  }
  const lines = body.split("\n")
  const batch = BATCH_HEAD.exec(lines[0] ?? "")
  return batch === null ? null : parseBatch(batch, lines)
}
