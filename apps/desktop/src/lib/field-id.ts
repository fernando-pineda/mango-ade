import { useId } from "react"

export function useFieldId(): (name: string) => string {
  const base = useId()
  return (name) => `${base}-${name}`
}
