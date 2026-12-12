import { RiGalleryLine } from "@remixicon/react"
import { lazy, Suspense } from "react"

import { Button } from "@/components/base/buttons/button"
import type { PlaceId } from "@/lib/ipc"
import { cx } from "@/utils/cx"

import type { Bot, Provider } from "./ipc"

export const GALLERY_PANEL_ID = "bot-image-gallery"

const ImageGallery = lazy(() => import("./image-gallery").then((module) => ({ default: module.ImageGallery })))

export function BotGalleryToggle({
  open,
  disabled = false,
  className,
  onToggle,
}: {
  open: boolean
  disabled?: boolean
  className?: string
  onToggle: () => void
}) {
  return (
    <Button
      aria-controls={open ? GALLERY_PANEL_ID : undefined}
      aria-expanded={open}
      aria-label="Images"
      className={cx("aria-expanded:bg-background-tertiary-default", className)}
      data-bot-gallery-trigger=""
      disabled={disabled}
      iconOnly
      leadingIcon={RiGalleryLine}
      size="small"
      variant="secondary"
      onClick={onToggle}
    />
  )
}

export function BotImageGallery({
  place,
  bot,
  providers,
  columns,
  disabled = false,
  onClose,
}: {
  place: PlaceId
  bot: Bot
  providers: readonly Provider[] | null
  columns: number
  disabled?: boolean
  onClose: () => void
}) {
  return (
    <Suspense fallback={<div className="h-full bg-background-full" data-image-gallery-loading="" />}>
      <ImageGallery
        columns={columns}
        disabled={disabled}
        owner={{ place, bot: bot.id }}
        provider={providers?.find((provider) => provider.id === bot.spec.provider)}
        onClose={onClose}
      />
    </Suspense>
  )
}
