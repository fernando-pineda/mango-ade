import { decodeMediaFrame, formatAttachmentSize } from "@/components/ai-elements/media-compress"
import type { PreparedAttachment } from "@/components/ai-elements/prompt-attachments"
import type { PlaceId } from "@/lib/ipc"

import { botAttachmentRange, botBeginUpload, botDiscardUploads, botUploadChunk, type MediaInput } from "./ipc"

export const TRANSFER_CHUNK_BYTES = 4 * 1024 * 1024
export const AUTO_LOAD_BYTES = 32 * 1024 * 1024

export type StagedAttachment = { kind: PreparedAttachment["kind"]; input: MediaInput }

export async function uploadAttachments(
  place: PlaceId,
  bot: number,
  attachments: readonly PreparedAttachment[],
): Promise<StagedAttachment[]> {
  const staged: StagedAttachment[] = []
  const begun: string[] = []
  try {
    for (const { kind, mimeType, name, body } of attachments) {
      const upload = await botBeginUpload(place, bot, kind, body.size)
      begun.push(upload)
      for (let offset = 0; offset < body.size; offset += TRANSFER_CHUNK_BYTES) {
        const chunk = new Uint8Array(await body.slice(offset, offset + TRANSFER_CHUNK_BYTES).arrayBuffer())
        await botUploadChunk(place, bot, upload, offset, chunk)
      }
      staged.push({ kind, input: { mimeType, name, upload, size: body.size } })
    }
  } catch (failure) {
    await discardStaged(place, bot, begun)
    throw failure
  }
  return staged
}

export async function discardStaged(place: PlaceId, bot: number, uploads: readonly string[]): Promise<void> {
  if (uploads.length > 0) await botDiscardUploads(place, bot, [...uploads]).catch(() => undefined)
}

export function stagedUploads(staged: readonly StagedAttachment[]): string[] {
  return staged.flatMap(({ input }) => ("upload" in input ? [input.upload] : []))
}

export function uploadingNotice(attachments: readonly PreparedAttachment[]): string | null {
  const [first] = attachments
  if (first === undefined) return null
  const total = attachments.reduce((sum, attachment) => sum + attachment.body.size, 0)
  const label = attachments.length === 1 ? first.name : `${String(attachments.length)} attachments`
  return `Uploading ${label} (${formatAttachmentSize(total)})`
}

export async function downloadAttachment(place: PlaceId, bot: number, id: string, signal?: AbortSignal): Promise<Blob> {
  const chunks: Uint8Array<ArrayBuffer>[] = []
  let offset = 0
  let size: number | null = null
  let mimeType = "application/octet-stream"
  while (size === null || offset < size) {
    signal?.throwIfAborted()
    const frame = decodeMediaFrame(await botAttachmentRange(place, bot, id, offset, TRANSFER_CHUNK_BYTES))
    const total = frame?.header.size
    const type = frame?.header.mimeType
    if (frame === null || typeof total !== "number" || typeof type !== "string") {
      throw new Error("the attachment download was malformed")
    }
    if (frame.bytes.byteLength === 0 && offset < total) throw new Error("the attachment download stopped early")
    size = total
    mimeType = type
    chunks.push(Uint8Array.from(frame.bytes))
    offset += frame.bytes.byteLength
  }
  return new Blob(chunks, { type: mimeType })
}
