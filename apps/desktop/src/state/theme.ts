import * as v from "valibot"

import { createStore } from "@/lib/store"
import { loadStored } from "@/lib/stored"

const STORAGE_KEY = "mango.theme"

const themeSchema = v.picklist(["system", "light", "dark"])

export type Theme = v.InferOutput<typeof themeSchema>

export type Scheme = "light" | "dark"

export const themeStore = createStore<Theme>(loadStored(STORAGE_KEY, themeSchema, "system"), (next) => {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
})

const darkQuery = () => window.matchMedia("(prefers-color-scheme: dark)")

function resolve(theme: Theme): Scheme {
  if (theme !== "system") return theme
  return darkQuery().matches ? "dark" : "light"
}

export const schemeStore = createStore<Scheme>("dark")

function apply() {
  const scheme = resolve(themeStore.get())
  document.documentElement.classList.toggle("dark", scheme === "dark")
  schemeStore.set(scheme)
}

export function startTheme() {
  apply()
  themeStore.subscribe(apply)
  darkQuery().addEventListener("change", apply)
}
