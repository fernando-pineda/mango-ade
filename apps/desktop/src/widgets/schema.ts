export type Json = null | boolean | number | string | Json[] | { [key: string]: Json }
export type JsonObject = { [key: string]: Json }

export type WidgetSize = "small" | "medium" | "large"

export const WIDGET_SIZES: readonly WidgetSize[] = ["small", "medium", "large"]

export const WIDGET_DIMENSIONS: Record<WidgetSize, { width: number; height: number }> = {
  small: { width: 170, height: 170 },
  medium: { width: 364, height: 170 },
  large: { width: 364, height: 382 },
}

export const SIZE_LABELS: Record<WidgetSize, string> = { small: "Small", medium: "Medium", large: "Large" }

export function isObject(value: Json | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function supportedSizes(spec: JsonObject): WidgetSize[] {
  const listed = spec.supported_sizes
  if (!Array.isArray(listed)) return [...WIDGET_SIZES]
  return WIDGET_SIZES.filter((size) => listed.includes(size))
}

export function layoutFor(spec: JsonObject, size: WidgetSize): Json {
  const layouts = spec.layouts
  return (isObject(layouts) ? layouts[size] : undefined) ?? spec.layout ?? null
}

export function textField(spec: JsonObject, key: string): string {
  const value = spec[key]
  return typeof value === "string" ? value : ""
}
