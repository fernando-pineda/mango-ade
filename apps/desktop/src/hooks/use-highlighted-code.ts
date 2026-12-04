import { useEffect, useState } from "react"
import { highlight, type CodeLine } from "rift-ds/code/highlight"

export function useHighlightedCode(code: string, language: string): CodeLine[] | undefined {
  const [result, setResult] = useState<{ code: string; language: string; lines: CodeLine[] } | null>(null)

  useEffect(() => {
    if (language === "") return
    let cancelled = false
    highlight(code, language)
      .then((lines) => {
        if (!cancelled) setResult({ code, language, lines })
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [code, language])

  return result?.code === code && result.language === language ? result.lines : undefined
}
