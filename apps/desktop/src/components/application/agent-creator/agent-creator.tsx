import type { ReactNode } from "react"

import { AgentAvatar } from "@/components/application/agent-avatar/agent-avatar"
import type { AvatarConfig } from "@/components/application/agent-avatar/model"
import { ColorWell } from "@/components/base/color-picker/color-picker"
import { cx } from "@/utils/cx"

import { EmotionPicker } from "./emotion-picker"
import { ShapeArc } from "./shape-arc"

const RAINBOW = "conic-gradient(from 90deg, hsl(0 85% 65%), hsl(60 85% 60%), hsl(120 70% 55%), hsl(180 75% 55%), hsl(240 80% 68%), hsl(300 75% 65%), hsl(360 85% 65%))"

export type AgentCreatorSwatch = { color: string; name: string }

export function AgentCreator({
  config,
  color,
  label,
  swatches,
  onShapeChange,
  onEyesChange,
  onColorChange,
  children,
}: {
  config: AvatarConfig
  color: string
  label: string
  swatches: readonly AgentCreatorSwatch[]
  onShapeChange: (shape: AvatarConfig["foldShape"]) => void
  onEyesChange: (eyes: AvatarConfig["eyes"]) => void
  onColorChange: (color: string) => void
  children: ReactNode
}) {
  const chosen = color.toLowerCase()
  const custom = !swatches.some((swatch) => swatch.color.toLowerCase() === chosen)
  return (
    <div className="flex flex-col" data-agent-creator="">
      <div className="relative -mx-4 h-[360px] shrink-0 overflow-hidden" data-agent-creator-stage="">
        <div className="pointer-events-none absolute left-1/2 top-[30px] z-10 -translate-x-1/2">
          <EmotionPicker config={config} onChange={onEyesChange} />
        </div>
        <div className="pointer-events-none absolute left-1/2 top-[83px] -translate-x-1/2">
          <AgentAvatar config={config} label={`${label}, live avatar preview`} size={162} />
        </div>
        <div className="pointer-events-none absolute inset-x-0 bottom-0">
          <ShapeArc config={config} onChange={onShapeChange} />
        </div>
      </div>
      <div className="mt-3 flex justify-center">
        <div className="flex max-w-full flex-wrap items-center justify-center gap-1 rounded-[19px] border border-border-button-default bg-background-primary-default p-[5px] shadow-xs">
          <div aria-label="Avatar color" className="flex flex-wrap items-center justify-center gap-1" role="radiogroup">
            {swatches.map((swatch) => {
              const active = swatch.color.toLowerCase() === chosen
              return (
                <button
                  key={swatch.color}
                  aria-checked={active}
                  aria-label={swatch.name}
                  className={cx(
                    "size-[26px] shrink-0 rounded-full outline-none transition-[scale,box-shadow] duration-150 ease-out hover:scale-110 focus-visible:ring-2 focus-visible:ring-border-focus-ring",
                    active && "ring-2 ring-border-focus-ring ring-offset-2 ring-offset-background-primary-default",
                  )}
                  role="radio"
                  style={{ backgroundColor: swatch.color }}
                  title={swatch.name}
                  type="button"
                  onClick={() => {
                    onColorChange(swatch.color)
                  }}
                />
              )
            })}
          </div>
          <div className="relative flex size-[26px] shrink-0 items-center justify-center" data-custom-color={custom ? "active" : ""}>
            <ColorWell
              aria-label={custom ? `Custom avatar color ${color}` : "Custom avatar color"}
              placement="bottom end"
              value={color}
              wellClassName={cx("size-[26px]", custom && "ring-2 ring-border-focus-ring ring-offset-2 ring-offset-background-primary-default")}
              onChange={(next) => {
                onColorChange(next.toString("hex").toLowerCase())
              }}
            />
            {custom ? null : <span aria-hidden className="pointer-events-none absolute inset-0 rounded-full" style={{ background: RAINBOW }} />}
          </div>
        </div>
      </div>
      <div className="mt-4 flex flex-col gap-3">{children}</div>
    </div>
  )
}

export function AgentCreatorCard({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cx("overflow-hidden rounded-2xl bg-background-secondary-default", className)}>{children}</div>
}

export function AgentCreatorRow({ label, htmlFor, className, children }: { label: string; htmlFor?: string; className?: string; children: ReactNode }) {
  return (
    <div className={cx("grid min-h-[52px] grid-cols-[96px_minmax(0,1fr)] items-center gap-2 border-b border-border-button-default py-2 ps-3 pe-2.5 last:border-b-0 dark:border-border-button-default/35", className)}>
      {htmlFor === undefined ? (
        <span className="text-body-regular text-text-primary">{label}</span>
      ) : (
        <label className="text-body-regular text-text-primary" htmlFor={htmlFor}>
          {label}
        </label>
      )}
      <div className="min-w-0">{children}</div>
    </div>
  )
}
