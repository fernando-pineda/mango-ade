import { RiDeleteBinLine, RiImageLine } from "@remixicon/react"
import { useRef } from "react"

import { Button } from "@/components/base/buttons/button"

import { RiUploadLine } from "./icons"
import { insertAsset } from "./actions"
import { useAssetUrl } from "./asset-url"
import { designStore, removeAsset, reportError, uploadAsset } from "./store"
import type { Asset } from "./types"

const MAX_INSERT = 480
const MAX_UPLOAD = 12 * 1024 * 1024

function naturalSize(url: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve) => {
    const image = new Image()
    image.onload = () => {
      const scale = Math.min(1, MAX_INSERT / Math.max(image.naturalWidth, image.naturalHeight, 1))
      resolve({ width: Math.round(image.naturalWidth * scale) || 320, height: Math.round(image.naturalHeight * scale) || 240 })
    }
    image.onerror = () => {
      resolve({ width: 320, height: 240 })
    }
    image.src = url
  })
}

function AssetTile({ asset }: { asset: Asset }) {
  const place = designStore.use((state) => state.place)
  const project = designStore.use((state) => state.project?.id ?? null)
  const url = useAssetUrl(place, project, asset.id)
  return (
    <div className="group relative flex flex-col gap-1" data-design-asset={asset.id}>
      <button
        aria-label={`Insert ${asset.name}`}
        className="flex aspect-square w-full cursor-pointer items-center justify-center overflow-hidden rounded-lg bg-background-tertiary-default outline-none hover:ring-2 hover:ring-accent-500 focus-visible:ring-2 focus-visible:ring-border-focus-ring"
        type="button"
        onClick={() => {
          if (url === null) {
            insertAsset(asset)
            return
          }
          void naturalSize(url).then((size) => {
            insertAsset(asset, size.width, size.height)
          })
        }}
      >
        {url === null ? <RiImageLine aria-hidden className="text-foreground-icon-tertiary" size={20} /> : <img alt="" className="size-full object-cover" draggable={false} src={url} />}
      </button>
      <span className="truncate px-0.5 text-caption-2-regular text-text-secondary">{asset.name}</span>
      <button
        aria-label={`Delete ${asset.name}`}
        className="absolute top-1 right-1 flex size-6 items-center justify-center rounded-md bg-background-primary-default/90 text-foreground-icon-secondary opacity-0 shadow-xs group-hover:opacity-100 hover:text-text-destructive"
        type="button"
        onClick={() => {
          void removeAsset(asset.id)
        }}
      >
        <RiDeleteBinLine aria-hidden size={13} />
      </button>
    </div>
  )
}

export function AssetsPanel() {
  const assets = designStore.use((state) => state.assets)
  const input = useRef<HTMLInputElement>(null)
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-2 pb-2" data-design-assets="">
      <Button
        className="mb-2 w-full"
        leadingIcon={RiUploadLine}
        size="small"
        variant="secondary"
        onClick={() => {
          input.current?.click()
        }}
      >
        Upload image
      </Button>
      <input
        ref={input}
        accept="image/png,image/jpeg,image/gif,image/webp,image/svg+xml"
        className="hidden"
        data-asset-upload=""
        multiple
        type="file"
        onChange={(event) => {
          const files = [...(event.target.files ?? [])]
          event.target.value = ""
          for (const file of files) {
            if (file.size > MAX_UPLOAD) {
              reportError(new Error(`${file.name} is larger than 12 MiB`))
              continue
            }
            void file.arrayBuffer().then((bytes) => uploadAsset(file.name, bytes))
          }
        }}
      />
      {assets.length === 0 ? <p className="px-1 text-caption-1-regular text-text-tertiary">PNG, JPEG, GIF, WebP and SVG images up to 12 MiB. They are stored on this machine's Mango.</p> : null}
      <div className="grid grid-cols-2 gap-2">
        {assets.map((asset) => (
          <AssetTile key={asset.id} asset={asset} />
        ))}
      </div>
    </div>
  )
}
