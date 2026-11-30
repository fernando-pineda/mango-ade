import type { ComponentProps } from "react"
import { Streamdown, useIsCodeFenceIncomplete, type ExtraProps } from "streamdown"

import { CodeBlock, CodeBlockActions, CodeBlockContent, CodeBlockCopyButton, CodeBlockHeader, CodeBlockLine, CodeBlockTitle } from "@/components/ui/code-block"
import { useHighlightedCode } from "@/hooks/use-highlighted-code"
import { cn } from "@/lib/utils"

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

const DEFAULT_COMPONENTS = { code: MarkdownCode }

export function Markdown({ className, components = DEFAULT_COMPONENTS, controls = false, ...props }: ComponentProps<typeof Streamdown>) {
  return (
    <Streamdown
      className={cn("cn-markdown w-full min-w-0 overflow-hidden", className)}
      components={components}
      controls={controls}
      data-slot="markdown"
      {...props}
    />
  )
}
