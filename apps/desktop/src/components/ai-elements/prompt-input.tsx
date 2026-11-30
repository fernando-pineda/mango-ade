import { useState, type ComponentProps, type KeyboardEvent, type SubmitEvent } from "react"
import type { ChatStatus } from "ai"

import { ArrowUpIcon } from "@/components/animate-ui/icons/arrow-up"
import { LoaderIcon } from "@/components/animate-ui/icons/loader"
import { PauseIcon } from "@/components/animate-ui/icons/pause"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

export type PromptInputProps = Omit<ComponentProps<"form">, "onSubmit"> & {
  onSubmit: (text: string, event: SubmitEvent<HTMLFormElement>) => void
}

export const PromptInput = ({ className, onSubmit, ...props }: PromptInputProps) => (
  <form
    className={cn(
      "flex w-full flex-col rounded-lg border bg-card shadow-xs transition-colors focus-within:border-ring/60",
      className,
    )}
    onSubmit={(event) => {
      event.preventDefault()
      const text = new FormData(event.currentTarget).get("message")
      onSubmit(typeof text === "string" ? text : "", event)
    }}
    {...props}
  />
)

export type PromptInputTextareaProps = ComponentProps<"textarea">

export const PromptInputTextarea = ({ className, placeholder = "Message", ...props }: PromptInputTextareaProps) => {
  const [composing, setComposing] = useState(false)

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || event.shiftKey || composing || event.nativeEvent.isComposing) return
    event.preventDefault()
    const form = event.currentTarget.form
    const submit = form?.querySelector<HTMLButtonElement>('button[type="submit"]')
    if (submit?.disabled) return
    form?.requestSubmit()
  }

  return (
    <textarea
      className={cn(
        "field-sizing-content max-h-48 min-h-16 w-full resize-none bg-transparent px-3 pt-3 text-sm outline-none placeholder:text-muted-foreground",
        className,
      )}
      name="message"
      placeholder={placeholder}
      onCompositionEnd={() => {
        setComposing(false)
      }}
      onCompositionStart={() => {
        setComposing(true)
      }}
      onKeyDown={handleKeyDown}
      {...props}
    />
  )
}

export type PromptInputFooterProps = ComponentProps<"div">

export const PromptInputFooter = ({ className, ...props }: PromptInputFooterProps) => (
  <div className={cn("flex items-center justify-between gap-2 p-2", className)} {...props} />
)

export type PromptInputSubmitProps = ComponentProps<typeof Button> & {
  status: ChatStatus
}

export const PromptInputSubmit = ({ className, status, size = "icon-sm", variant = "default", ...props }: PromptInputSubmitProps) => {
  const busy = status === "submitted" || status === "streaming"
  return (
    <Button aria-label={busy ? "Stop" : "Send"} className={cn(className)} size={size} type={busy ? "button" : "submit"} variant={variant} {...props}>
      {status === "submitted" ? <LoaderIcon animate loop size={14} /> : busy ? <PauseIcon size={14} /> : <ArrowUpIcon animateOnHover size={14} />}
    </Button>
  )
}
