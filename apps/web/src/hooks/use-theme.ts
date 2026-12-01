import { useCallback, useEffect, useState } from "react"

export type ThemeMode = "system" | "light" | "dark"

const STORAGE_KEY = "mango-theme"

function isThemeMode(value: string | null): value is ThemeMode {
  return value === "system" || value === "light" || value === "dark"
}

function resolveDark(mode: ThemeMode): boolean {
  if (mode === "dark") return true
  if (mode === "light") return false
  return window.matchMedia("(prefers-color-scheme: dark)").matches
}

export function useTheme(): {
  readonly theme: ThemeMode
  readonly setTheme: (next: ThemeMode) => void
} {
  const [theme, setThemeState] = useState<ThemeMode>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY)
      return isThemeMode(saved) ? saved : "dark"
    } catch {
      return "dark"
    }
  })

  useEffect(() => {
    const apply = () => {
      document.documentElement.classList.toggle("dark", resolveDark(theme))
    }
    apply()
    if (theme !== "system") return
    const mq = window.matchMedia("(prefers-color-scheme: dark)")
    mq.addEventListener("change", apply)
    return () => {
      mq.removeEventListener("change", apply)
    }
  }, [theme])

  const setTheme = useCallback((next: ThemeMode) => {
    setThemeState(next)
    try {
      localStorage.setItem(STORAGE_KEY, next)
    } catch {
      return
    }
  }, [])

  return { theme, setTheme }
}
