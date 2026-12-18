import { RiCheckLine, RiFullscreenLine } from "@remixicon/react"
import { useEffect, useMemo, useState } from "react"

import { readTheme, subscribeTheme, themeName, type FrameTheme, type ThemeName } from "@/apps/theme-tokens"
import { Button } from "@/components/base/buttons/button"
import { Modal, ModalBody, ModalHeader } from "@/components/base/modal/modal"
import { SegmentedControl, SegmentedControlItem } from "@/components/base/segmented-control/segmented-control"
import type { PlaceId } from "@/lib/ipc"
import { cx } from "@/utils/cx"

import { useMediaUrl } from "./attachment-url"
import type { UiComponent, UiMedia } from "./ipc"
import { MediaPlaceholder } from "./media-placeholder"
import { mockupDocument } from "./ui-options/frame-document"
import { sanitizeMockup } from "./ui-options/sanitize"
import { tailwindCssFor } from "./ui-options/tailwind"

type Owner = { place: PlaceId; bot: number }
type DesignOptions = Extract<UiComponent, { kind: "ui_options" }>
type DesignOption = DesignOptions["options"][number]
type Width = "desktop" | "mobile"

const DEFAULT_HEIGHT = 320
const CARD_MAX_HEIGHT = 480
const EXPANDED_MIN_HEIGHT = 560
const MOBILE_WIDTH = 390

function useAppTheme(): FrameTheme {
  const [theme, setTheme] = useState(readTheme)
  useEffect(() => subscribeTheme(setTheme), [])
  return theme
}

function themeNamed(name: ThemeName, current: FrameTheme): FrameTheme {
  if ((name === "dark") === current.dark) return current
  const probe = document.createElement("div")
  probe.className = name
  probe.hidden = true
  const accent = document.documentElement.getAttribute("data-accent")
  if (accent !== null) probe.setAttribute("data-accent", accent)
  document.body.append(probe)
  try {
    return readTheme(probe)
  } finally {
    probe.remove()
  }
}

type Styles = { css: string } | { error: string }

function useMockup(html: string, theme: FrameTheme): string | Error | null {
  const mockup = useMemo(() => sanitizeMockup(html), [html])
  const [styles, setStyles] = useState<{ for: typeof mockup; styles: Styles } | null>(null)
  useEffect(() => {
    let live = true
    tailwindCssFor(mockup.classes).then(
      (css) => {
        if (live) setStyles({ for: mockup, styles: { css } })
      },
      (failure: unknown) => {
        if (live) setStyles({ for: mockup, styles: { error: String(failure) } })
      },
    )
    return () => {
      live = false
    }
  }, [mockup])
  return useMemo(() => {
    if (styles?.for !== mockup) return null
    if ("error" in styles.styles) return new Error(styles.styles.error)
    return mockupDocument(mockup.markup, styles.styles.css, theme)
  }, [mockup, styles, theme])
}

function MockupFrame({ html, title, height, theme, className }: { html: string; title: string; height: number; theme: FrameTheme; className?: string }) {
  const document = useMockup(html, theme)
  if (document === null) {
    return <div aria-busy className={cx("w-full animate-pulse bg-background-tertiary-default motion-reduce:animate-none", className)} data-ui-option-loading="" style={{ height }} />
  }
  if (document instanceof Error) {
    return (
      <p className="flex w-full items-center justify-center p-4 text-caption-1-regular text-text-destructive" role="alert" style={{ height }}>
        Could not build this mockup: {document.message}
      </p>
    )
  }
  return (
    <iframe
      className={cx("block w-full border-0", className)}
      data-ui-option-frame=""
      referrerPolicy="no-referrer"
      sandbox=""
      srcDoc={document}
      style={{ height }}
      title={title}
    />
  )
}

function OptionImage({ owner, media, className }: { owner: Owner; media: UiMedia; className: string }) {
  const { url, failed } = useMediaUrl(owner.place, owner.bot, media.source)
  if (url === null) return <MediaPlaceholder alt={media.alt} failed={failed} />
  return <img alt={media.alt} className={className} data-ui-option-image="" loading="lazy" src={url} />
}

function Preview({ owner, option, theme }: { owner: Owner; option: DesignOption; theme: FrameTheme }) {
  if (option.preview.type === "image") return <OptionImage className="block h-60 w-full object-contain" media={option.preview.media} owner={owner} />
  return <MockupFrame height={Math.min(option.preview.height ?? DEFAULT_HEIGHT, CARD_MAX_HEIGHT)} html={option.preview.html} theme={theme} title={option.title} />
}

function Choices<T extends string>({ label, value, choices, onChange }: { label: string; value: T; choices: readonly (readonly [T, string])[]; onChange: (value: T) => void }) {
  return (
    <SegmentedControl
      aria-label={label}
      selectedKeys={[value]}
      onSelectionChange={(keys) => {
        const next = choices.find(([key]) => keys.has(key))
        if (next !== undefined) onChange(next[0])
      }}
    >
      {choices.map(([key, text]) => (
        <SegmentedControlItem key={key} id={key}>
          {text}
        </SegmentedControlItem>
      ))}
    </SegmentedControl>
  )
}

const THEMES = [
  ["light", "Light"],
  ["dark", "Dark"],
] as const

const WIDTHS = [
  ["desktop", "Desktop"],
  ["mobile", "Mobile"],
] as const

function Expanded({ owner, option, theme, onClose }: { owner: Owner; option: DesignOption; theme: FrameTheme; onClose: () => void }) {
  const [name, setName] = useState<ThemeName>(themeName())
  const [width, setWidth] = useState<Width>("desktop")
  const forced = useMemo(() => themeNamed(name, theme), [name, theme])
  return (
    <Modal
      aria-label={option.title}
      isOpen
      size="xl"
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <ModalHeader description={option.description} title={option.title} />
      <ModalBody className="flex flex-col gap-3">
        {option.preview.type === "image" ? (
          <OptionImage className="max-h-[70dvh] w-full rounded-xl object-contain" media={option.preview.media} owner={owner} />
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2" data-ui-option-controls="">
              <Choices choices={THEMES} label="Preview theme" value={name} onChange={setName} />
              <Choices choices={WIDTHS} label="Preview width" value={width} onChange={setWidth} />
            </div>
            <div className="flex justify-center overflow-auto rounded-xl border border-separator-border bg-background-tertiary-default">
              <div className="max-w-full shrink-0" data-ui-option-width={width} style={{ width: width === "mobile" ? MOBILE_WIDTH : "100%" }}>
                <MockupFrame
                  className="max-h-[65dvh]"
                  height={Math.max(option.preview.height ?? DEFAULT_HEIGHT, EXPANDED_MIN_HEIGHT)}
                  html={option.preview.html}
                  theme={forced}
                  title={option.title}
                />
              </div>
            </div>
          </>
        )}
      </ModalBody>
    </Modal>
  )
}

function OptionCard({ owner, option, theme, chosen, onChoose }: { owner: Owner; option: DesignOption; theme: FrameTheme; chosen: string | null; onChoose: () => void }) {
  const [expanded, setExpanded] = useState(false)
  const picked = chosen === option.id
  return (
    <article
      className={cx(
        "flex min-w-0 flex-col overflow-hidden rounded-2xl border bg-background-primary-default shadow-card",
        picked ? "border-accent-500 ring-1 ring-accent-500" : "border-separator-border",
      )}
      data-chosen={picked ? "" : undefined}
      data-ui-option={option.id}
    >
      <div className="relative border-b border-separator-border bg-background-tertiary-default">
        <Preview option={option} owner={owner} theme={theme} />
        <Button
          aria-label={`Expand ${option.title}`}
          className="absolute top-2 right-2 shadow-card"
          iconOnly
          leadingIcon={RiFullscreenLine}
          size="small"
          variant="secondary"
          onClick={() => {
            setExpanded(true)
          }}
        />
      </div>
      <div className="flex flex-1 flex-col gap-1 p-3">
        <h4 className="text-body-2-medium text-text-primary [overflow-wrap:anywhere]">{option.title}</h4>
        {option.description === undefined ? null : <p className="text-caption-1-regular text-text-secondary [overflow-wrap:anywhere]">{option.description}</p>}
      </div>
      <div className="px-3 pb-3">
        {picked ? (
          <p className="flex h-8 items-center justify-center gap-1.5 rounded-lg bg-accent-500/10 text-body-medium text-accent-700 dark:text-accent-300" data-ui-option-chosen="" role="status">
            <RiCheckLine aria-hidden className="size-4" />
            Chosen
          </p>
        ) : (
          <Button className="w-full" data-ui-option-choose="" disabled={chosen !== null} size="small" variant="secondary" onClick={onChoose}>
            Choose option
          </Button>
        )}
      </div>
      {expanded ? (
        <Expanded
          option={option}
          owner={owner}
          theme={theme}
          onClose={() => {
            setExpanded(false)
          }}
        />
      ) : null}
    </article>
  )
}

export default function GenerativeUiOptions({
  owner,
  component,
  chosen,
  error,
  onChoose,
}: {
  owner: Owner
  component: DesignOptions
  chosen: string | null
  error: string | null
  onChoose: (option: DesignOption) => void
}) {
  const theme = useAppTheme()
  return (
    <section className="@container flex min-w-0 flex-col gap-3" data-ui="ui_options">
      {component.title === undefined && component.prompt === undefined ? null : (
        <header className="flex flex-col gap-0.5">
          {component.title === undefined ? null : <h3 className="text-body-2-medium text-text-primary">{component.title}</h3>}
          {component.prompt === undefined ? null : <p className="text-caption-1-regular text-text-secondary">{component.prompt}</p>}
        </header>
      )}
      <div className="grid grid-cols-1 gap-3 @lg:grid-cols-2">
        {component.options.map((option) => (
          <OptionCard
            key={option.id}
            chosen={chosen}
            option={option}
            owner={owner}
            theme={theme}
            onChoose={() => {
              onChoose(option)
            }}
          />
        ))}
      </div>
      {chosen === "" ? <p className="text-caption-1-regular text-text-secondary">You replied to these options in the chat.</p> : null}
      {error === null ? null : (
        <p className="text-caption-1-regular text-text-destructive" role="alert">
          Could not send your choice: {error}
        </p>
      )}
    </section>
  )
}
