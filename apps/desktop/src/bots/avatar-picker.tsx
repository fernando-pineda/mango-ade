import { useMemo } from "react"

import { AgentAvatar } from "@/components/application/agent-avatar/agent-avatar"
import { cx } from "@/utils/cx"

import { AVATAR_COLORS, AVATAR_SHAPES, resolveSilhouette, silhouetteConfig } from "./avatar-model"

function Silhouette({ shape, color }: { shape: string; color: string }) {
  const config = useMemo(() => silhouetteConfig({ shape, color }), [shape, color])
  return <AgentAvatar config={config} label="" paused size={32} />
}

export function AvatarPicker({
  shape,
  color,
  onShapeChange,
  onColorChange,
}: {
  shape: string
  color: string
  onShapeChange: (shape: string) => void
  onColorChange: (color: string) => void
}) {
  const selected = resolveSilhouette(shape)
  const chosen = color.toLowerCase()

  return (
    <div className="flex flex-col gap-3">
      <div
        aria-label="Color"
        className="flex h-[38px] w-fit items-center gap-1 rounded-full border border-border-button-default bg-background-primary-default p-[5px] shadow-xs"
        role="radiogroup"
      >
        {AVATAR_COLORS.map((swatch) => (
          <button
            key={swatch.id}
            aria-checked={swatch.id === chosen}
            aria-label={swatch.name}
            className={cx(
              "size-[26px] rounded-full transition-shadow",
              swatch.id === chosen && "ring-2 ring-border-focus-ring ring-offset-2 ring-offset-background-primary-default",
            )}
            role="radio"
            style={{ backgroundColor: swatch.id }}
            title={swatch.name}
            type="button"
            onClick={() => {
              onColorChange(swatch.id)
            }}
          />
        ))}
      </div>
      <div aria-label="Shape" className="grid grid-cols-9 gap-1" role="radiogroup">
        {AVATAR_SHAPES.map((option) => (
          <button
            key={option.id}
            aria-checked={option.id === selected}
            aria-label={option.name}
            className={cx(
              "flex aspect-square items-center justify-center rounded-xl outline-none transition-colors hover:bg-background-secondary-default focus-visible:ring-2 focus-visible:ring-border-focus-ring",
              option.id === selected && "bg-background-secondary-default ring-1 ring-border-button-default",
            )}
            role="radio"
            title={option.name}
            type="button"
            onClick={() => {
              onShapeChange(option.id)
            }}
          >
            <Silhouette color={color} shape={option.id} />
          </button>
        ))}
      </div>
    </div>
  )
}
