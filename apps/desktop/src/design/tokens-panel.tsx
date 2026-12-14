import { RiAddLine, RiDeleteBinLine } from "@remixicon/react"
import { useState } from "react"

import { cx } from "@/utils/cx"

import { ColorField, ICON_BUTTON, LABEL, NumberField, TextField } from "./fields"
import { setTokens, designStore } from "./store"
import { TOKEN_CATEGORIES, TOKEN_NAME, tokenNames, type TokenCategory } from "./tokens"
import type { DesignTokens } from "./types"
import { isColor, isFontFamily } from "./validate"

function withToken(tokens: DesignTokens, category: TokenCategory, name: string, value: unknown): DesignTokens {
  const next = Object.fromEntries(Object.entries(tokens[category]).filter(([key]) => key !== name))
  if (value !== null) next[name] = value
  return { ...tokens, [category]: next }
}

export const TOKEN_PLACEHOLDERS: Record<TokenCategory, string> = { colors: "brand-dark", spacing: "section-gap", radii: "card", typography: "heading", shadows: "elevated" }

const DEFAULTS: Record<TokenCategory, unknown> = { colors: "#ff6b00", spacing: 16, radii: 8, typography: { family: "Inter", size: 16, weight: 400, lineHeight: 1.5 }, shadows: "0 4px 12px rgb(0 0 0 / 0.15)" }

function TokenRow({ tokens, category, name }: { tokens: DesignTokens; category: TokenCategory; name: string }) {
  const save = (value: unknown) => {
    void setTokens(withToken(tokens, category, name, value))
  }
  const remove = (
    <button aria-label={"Delete token " + name} className={ICON_BUTTON} type="button" onClick={() => {
      void setTokens(withToken(tokens, category, name, null))
    }}>
      <RiDeleteBinLine aria-hidden size={13} />
    </button>
  )
  if (category === "colors") {
    return (
      <div className="flex items-end gap-1" data-token-row={name}>
        <div className="min-w-0 flex-1">
          <ColorField label={name} value={tokens.colors[name] ?? ""} onCommit={(value) => {
            if (isColor(value)) save(value)
          }} />
        </div>
        {remove}
      </div>
    )
  }
  if (category === "spacing" || category === "radii") {
    return (
      <div className="flex items-end gap-1" data-token-row={name}>
        <div className="min-w-0 flex-1">
          <NumberField label={name} max={10000} min={0} value={tokens[category][name] ?? 0} onCommit={save} />
        </div>
        {remove}
      </div>
    )
  }
  if (category === "shadows") {
    return (
      <div className="flex items-end gap-1" data-token-row={name}>
        <div className="flex min-w-0 flex-1 items-end gap-1.5">
          <span className="mb-1 size-5 shrink-0 rounded-md bg-background-primary-default" style={{ boxShadow: tokens.shadows[name] }} />
          <div className="min-w-0 flex-1">
            <TextField label={name} value={tokens.shadows[name] ?? ""} onCommit={save} />
          </div>
        </div>
        {remove}
      </div>
    )
  }
  const font = tokens.typography[name]
  if (font === undefined) return null
  return (
    <div className="flex flex-col gap-1.5 rounded-lg bg-background-primary-default p-2" data-token-row={name}>
      <div className="flex items-center justify-between">
        <span className="truncate text-caption-1-semibold text-text-primary" style={{ fontFamily: font.family, fontWeight: font.weight }}>
          {name}
        </span>
        {remove}
      </div>
      <TextField label="Family" value={font.family} onCommit={(family) => {
        if (isFontFamily(family)) save({ ...font, family })
      }} />
      <div className="grid grid-cols-3 gap-1.5">
        <NumberField label="Size" max={1000} min={1} value={font.size} onCommit={(size) => {
          save({ ...font, size })
        }} />
        <NumberField label="Weight" max={1000} min={100} step={100} value={font.weight} onCommit={(weight) => {
          save({ ...font, weight })
        }} />
        <NumberField label="Line" max={5} min={0.5} step={0.05} value={font.lineHeight} onCommit={(lineHeight) => {
          save({ ...font, lineHeight })
        }} />
      </div>
    </div>
  )
}

export function TokensPanel() {
  const tokens = designStore.use((state) => state.project?.settings.tokens)
  const [category, setCategory] = useState<TokenCategory>("colors")
  const [draft, setDraft] = useState("")
  if (tokens === undefined) return null
  const names = tokenNames(tokens, category)
  const valid = TOKEN_NAME.test(draft) && !names.includes(draft)
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-tokens-panel="">
      <div className="flex flex-wrap gap-1 px-2 pb-2" role="tablist" aria-label="Token categories">
        {TOKEN_CATEGORIES.map((item) => (
          <button key={item.id} aria-selected={category === item.id} className={cx("h-6 cursor-pointer rounded-md px-2 text-caption-1-medium", category === item.id ? "bg-background-tertiary-default text-text-primary" : "text-text-secondary hover:text-text-primary")} data-token-category={item.id} role="tab" type="button" onClick={() => {
            setCategory(item.id)
          }}>
            {item.label}
          </button>
        ))}
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-3 pb-3">
        {names.map((name) => (
          <TokenRow key={category + ":" + name} category={category} name={name} tokens={tokens} />
        ))}
        <form className="flex items-end gap-1" onSubmit={(event) => {
          event.preventDefault()
          if (!valid) return
          void setTokens(withToken(tokens, category, draft, DEFAULTS[category]))
          setDraft("")
        }}>
          <label className="flex min-w-0 flex-1 flex-col gap-1">
            <span className={LABEL}>New {category} token</span>
            <input aria-label="New token name" className="h-7 w-full rounded-md bg-background-tertiary-default px-2 text-body-2-regular text-text-primary outline-none focus:ring-2 focus:ring-border-focus-ring" placeholder={TOKEN_PLACEHOLDERS[category]} value={draft} onChange={(event) => {
              setDraft(event.target.value.toLowerCase())
            }} onKeyDown={(event) => {
              event.stopPropagation()
            }} />
          </label>
          <button aria-label="Add token" className={ICON_BUTTON} disabled={!valid} type="submit">
            <RiAddLine aria-hidden size={14} />
          </button>
        </form>
        <p className="text-caption-2-regular text-text-secondary">Use them as var(--ds-color-name), var(--ds-space-name) and so on, or bind a field with the palette button in Style.</p>
      </div>
    </div>
  )
}
