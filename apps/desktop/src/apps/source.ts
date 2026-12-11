import type { AppFile } from "./ipc"

export function mergeFiles(
  previous: readonly AppFile[] | null,
  fresh: readonly AppFile[],
  edits: ReadonlyMap<string, string>,
): { files: AppFile[]; edits: Map<string, string> } {
  const textOf = (files: readonly AppFile[] | null, path: string) => files?.find((file) => file.path === path)?.text
  const kept = new Map([...edits].filter(([path, text]) => textOf(previous, path) !== text && textOf(fresh, path) !== text))
  const local = (previous ?? []).filter((file) => kept.has(file.path) && !fresh.some((current) => current.path === file.path))
  return { files: [...fresh, ...local], edits: kept }
}

export function changedFiles(files: readonly AppFile[], edits: ReadonlyMap<string, string>): { path: string; text: string }[] {
  return [...edits]
    .filter(([path, text]) => files.find((file) => file.path === path)?.text !== text)
    .map(([path, text]) => ({ path, text }))
}
