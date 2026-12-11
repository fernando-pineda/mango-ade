import { gradientLine, radialRadius, type Paint, type Scene, type SceneNode } from "./export-scene"

function roundRect(context: CanvasRenderingContext2D | Path2D, node: SceneNode, inset = 0) {
  const radii = node.radii.map((radius) => Math.max(0, radius - inset))
  context.roundRect(node.x + inset, node.y + inset, Math.max(0, node.width - inset * 2), Math.max(0, node.height - inset * 2), radii)
}

function style(context: CanvasRenderingContext2D, paint: Paint, x: number, y: number, width: number, height: number): string | CanvasGradient {
  if (paint.kind === "solid") return paint.color
  const gradient =
    paint.gradient.type === "radial"
      ? context.createRadialGradient(x + width / 2, y + height / 2, 0, x + width / 2, y + height / 2, radialRadius(width, height))
      : (() => {
          const line = gradientLine(paint.gradient.angle, x, y, width, height)
          return context.createLinearGradient(line.x1, line.y1, line.x2, line.y2)
        })()
  for (const stop of paint.gradient.stops) {
    try {
      gradient.addColorStop(Math.min(1, Math.max(0, stop.at / 100)), stop.color)
    } catch {
      gradient.addColorStop(Math.min(1, Math.max(0, stop.at / 100)), "transparent")
    }
  }
  return gradient
}

function loadImage(source: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => {
      resolve(image)
    }
    image.onerror = () => {
      reject(new Error("an image could not be decoded"))
    }
    image.src = source
  })
}

async function draw(context: CanvasRenderingContext2D, node: SceneNode, scale: number) {
  context.save()
  context.globalAlpha *= node.opacity
  if (node.blur > 0) context.filter = `blur(${String(node.blur)}px)`
  const far = 100_000
  for (const shadow of node.shadows.filter((item) => !item.inset)) {
    context.save()
    context.shadowColor = shadow.color
    context.shadowBlur = shadow.blur * scale
    context.shadowOffsetX = (shadow.x + far) * scale
    context.shadowOffsetY = shadow.y * scale
    context.fillStyle = "#000"
    context.beginPath()
    context.roundRect(node.x - far - shadow.spread, node.y - shadow.spread, node.width + shadow.spread * 2, node.height + shadow.spread * 2, node.radii.map((radius) => radius + Math.max(0, shadow.spread)))
    context.fill()
    context.restore()
  }
  if (node.fill !== null) {
    context.beginPath()
    roundRect(context, node)
    context.fillStyle = style(context, node.fill, node.x, node.y, node.width, node.height)
    context.fill()
  }
  if (node.image !== null) {
    const image = await loadImage(node.image).catch(() => null)
    if (image !== null) {
      context.save()
      context.beginPath()
      roundRect(context, node)
      context.clip()
      const cover = Math.max(node.width / image.naturalWidth, node.height / image.naturalHeight)
      const width = image.naturalWidth * cover
      const height = image.naturalHeight * cover
      context.drawImage(image, node.x + (node.width - width) / 2, node.y + (node.height - height) / 2, width, height)
      context.restore()
    }
  }
  if (node.vector !== null) {
    const vector = node.vector
    context.save()
    context.translate(node.x, node.y)
    context.scale(node.width / Math.max(1, vector.viewBox.width), node.height / Math.max(1, vector.viewBox.height))
    const path = new Path2D(vector.d)
    if (vector.fill !== null) {
      context.fillStyle = style(context, vector.fill, 0, 0, vector.viewBox.width, vector.viewBox.height)
      context.fill(path, vector.fillRule === "evenodd" ? "evenodd" : "nonzero")
    }
    if (vector.stroke !== null && vector.strokeWidth > 0) {
      context.strokeStyle = vector.stroke
      context.lineWidth = vector.strokeWidth
      context.lineCap = vector.linecap as CanvasLineCap
      context.lineJoin = vector.linejoin as CanvasLineJoin
      if (vector.dash !== null) context.setLineDash(vector.dash.split(/[\s,]+/).map(Number).filter(Number.isFinite))
      context.stroke(path)
    }
    context.restore()
  }
  if (node.line !== null) {
    context.beginPath()
    context.moveTo(node.x, node.y)
    context.lineTo(node.x + node.width, node.y + node.height)
    context.strokeStyle = node.line.color
    context.lineWidth = node.line.width
    context.lineCap = "round"
    context.stroke()
  }
  if (node.text !== null) {
    const text = node.text
    context.font = `${text.style} ${String(text.weight)} ${String(text.size)}px ${text.family}`
    context.fillStyle = style(context, text.paint, node.x, node.y, node.width, node.height)
    context.textBaseline = "alphabetic"
    if ("letterSpacing" in context) context.letterSpacing = `${String(text.letterSpacing)}px`
    for (const line of text.lines) {
      context.fillText(line.text, node.x + line.x, node.y + line.y)
      if (text.decoration.includes("underline") || text.decoration.includes("line-through")) {
        const y = node.y + line.y + (text.decoration.includes("underline") ? text.size * 0.12 : -text.size * 0.3)
        context.fillRect(node.x + line.x, y, line.width, Math.max(1, text.size / 14))
      }
    }
  }
  if (node.children.length > 0) {
    context.save()
    if (node.clip) {
      context.beginPath()
      roundRect(context, node)
      context.clip()
    }
    for (const child of node.children) await draw(context, child, scale)
    context.restore()
  }
  if (node.stroke !== null && node.stroke.width > 0) {
    context.beginPath()
    roundRect(context, node, node.stroke.width / 2)
    context.strokeStyle = node.stroke.color
    context.lineWidth = node.stroke.width
    context.setLineDash(node.stroke.dash)
    context.stroke()
  }
  context.restore()
}

export const MAX_PNG_PIXELS = 64_000_000

export async function scenePng(scene: Scene, scale: number): Promise<Blob> {
  const width = Math.max(1, Math.ceil(scene.width * scale))
  const height = Math.max(1, Math.ceil(scene.height * scale))
  if (width * height > MAX_PNG_PIXELS) throw new Error("this export is too large for a PNG; export a smaller selection or 1x")
  const canvas = document.createElement("canvas")
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext("2d")
  if (context === null) throw new Error("PNG export needs a 2D canvas")
  context.scale(scale, scale)
  for (const node of scene.nodes) await draw(context, node, scale)
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob === null) reject(new Error("the PNG could not be encoded"))
      else resolve(blob)
    }, "image/png")
  })
}
