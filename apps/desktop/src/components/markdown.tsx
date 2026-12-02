import type { ComponentProps, MouseEvent } from "react"
import { Streamdown, useIsCodeFenceIncomplete, type ExtraProps } from "streamdown"

import { CodeBlock, CodeBlockActions, CodeBlockContent, CodeBlockCopyButton, CodeBlockHeader, CodeBlockLine, CodeBlockTitle } from "@/components/ui/code-block"
import { useHighlightedCode } from "@/hooks/use-highlighted-code"
import { openUrl } from "@/lib/ipc"
import { report } from "@/lib/report"
import { cn } from "@/lib/utils"

const INCOMPLETE_LINK_HREF = "streamdown:incomplete-link"

function isExternalHttpUrl(href: string | undefined): href is string {
  if (!href) return false
  try {
    const { protocol } = new URL(href)
    return protocol === "http:" || protocol === "https:"
  } catch {
    return false
  }
}

function MarkdownLink({
  children,
  className,
  href,
  onClick,
  rel = "noreferrer",
  target = "_blank",
  ...props
}: ComponentProps<"a"> & ExtraProps) {
  const domProps = { ...props }
  delete domProps.node
  const incomplete = href === INCOMPLETE_LINK_HREF

  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event)
    if (event.defaultPrevented) return
    if (incomplete) {
      event.preventDefault()
      return
    }
    if (isExternalHttpUrl(href)) {
      event.preventDefault()
      void openUrl(href).catch(report)
    }
  }

  return (
    <a
      className={cn("wrap-anywhere font-medium text-primary underline", className)}
      data-incomplete={incomplete}
      data-streamdown="link"
      href={href}
      rel={rel}
      target={target}
      {...domProps}
      onClick={handleClick}
    >
      {children}
    </a>
  )
}

function MarkdownCodeBlock({ code, language }: { code: string; language: string }) {
  const incomplete = useIsCodeFenceIncomplete()
  const lines = useHighlightedCode(code, language)

  return (
    <CodeBlock>
      <CodeBlockHeader>
        <CodeBlockTitle>{language || "text"}</CodeBlockTitle>
        <CodeBlockActions>
          <CodeBlockCopyButton disabled={incomplete} value={code} />
        </CodeBlockActions>
      </CodeBlockHeader>
      <CodeBlockContent lineNumbers>
        {lines.map((line, index) => (
          <CodeBlockLine key={index}>{line}</CodeBlockLine>
        ))}
      </CodeBlockContent>
    </CodeBlock>
  )
}

function MarkdownCode({ className, children, ...props }: ComponentProps<"code"> & ExtraProps) {
  if (!("data-block" in props)) {
    const domProps = { ...props }
    delete domProps.node
    return (
      <code className={cn("rounded-sm bg-muted px-1 py-0.5 font-mono text-[0.9em]", className)} {...domProps}>
        {children}
      </code>
    )
  }

  return (
    <MarkdownCodeBlock
      code={typeof children === "string" ? children : ""}
      language={/language-(\S+)/.exec(className ?? "")?.[1] ?? ""}
    />
  )
}

const DEFAULT_COMPONENTS = { a: MarkdownLink, code: MarkdownCode }
const DEFAULT_LINK_SAFETY: NonNullable<ComponentProps<typeof Streamdown>["linkSafety"]> = {
  enabled: false,
}

export function Markdown({
  className,
  components,
  controls = false,
  linkSafety = DEFAULT_LINK_SAFETY,
  ...props
}: ComponentProps<typeof Streamdown>) {
  const resolvedComponents = components ? { ...DEFAULT_COMPONENTS, ...components } : DEFAULT_COMPONENTS
  return (
    <Streamdown
      className={cn("cn-markdown w-full min-w-0 overflow-hidden", className)}
      components={resolvedComponents}
      controls={controls}
      data-slot="markdown"
      linkSafety={linkSafety}
      {...props}
    />
  )
}
