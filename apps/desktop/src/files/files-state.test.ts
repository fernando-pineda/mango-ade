import { afterEach, describe, expect, it, vi } from "vitest"

import { viewStore } from "@/state/view"

import { filesPlaceStore, openFolderStore, revealInFiles, selectedFileStore, showHiddenStore } from "./files-state"

vi.hoisted(() => {
  const saved = new Map<string, string>()
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => saved.set(key, value),
  })
})

afterEach(() => {
  filesPlaceStore.set("host")
  openFolderStore.set({})
  selectedFileStore.set({})
  showHiddenStore.set(false)
  viewStore.set("terminals")
})

describe("revealInFiles", () => {
  it("opens the parent folder of a file on its place, selects it and shows Files", () => {
    revealInFiles("host", "/home/me/repo/src/main.rs", "file")
    expect(filesPlaceStore.get()).toBe("host")
    expect(openFolderStore.get()).toEqual({ host: "/home/me/repo/src" })
    expect(selectedFileStore.get().host).toEqual({ dir: "/home/me/repo/src", name: "main.rs" })
    expect(showHiddenStore.get()).toBe(false)
    expect(viewStore.get()).toBe("files")
  })

  it("opens a folder itself with nothing selected", () => {
    selectedFileStore.set({ host: { dir: "/old", name: "x" } })
    revealInFiles("host", "/home/me/repo", "directory")
    expect(openFolderStore.get().host).toBe("/home/me/repo")
    expect(selectedFileStore.get().host).toBeUndefined()
  })

  it("shows hidden files when the revealed name is hidden", () => {
    revealInFiles("host", "/home/me/.zshrc", "file")
    expect(selectedFileStore.get().host).toEqual({ dir: "/home/me", name: ".zshrc" })
    expect(showHiddenStore.get()).toBe(true)
  })

  it("switches Files to the place of a local session and keeps the other place's folder", () => {
    openFolderStore.set({ host: "/srv" })
    revealInFiles("local", "/Users/me/notes.txt", "file")
    expect(filesPlaceStore.get()).toBe("local")
    expect(openFolderStore.get()).toEqual({ host: "/srv", local: "/Users/me" })
    expect(selectedFileStore.get().local).toEqual({ dir: "/Users/me", name: "notes.txt" })
  })
})
