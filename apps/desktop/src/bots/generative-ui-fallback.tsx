import type { UiComponent } from "./ipc"

export function GenerativeUiFallback({ kind }: { kind: UiComponent["kind"] }) {
  return <div aria-busy className="h-24 w-full animate-pulse rounded-2xl bg-background-tertiary-default motion-reduce:animate-none" data-ui={kind} data-ui-loading="" />
}
