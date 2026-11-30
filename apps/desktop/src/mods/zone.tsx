import { Component, type ComponentType, type ReactNode } from "react"

import { markFailed, type Filler } from "./store"

class Boundary extends Component<{ name: string; children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidCatch(error: Error) {
    console.error(`mod ${this.props.name} failed to render`, error)
    markFailed(this.props.name, error.message)
  }

  render() {
    return this.state.failed ? null : this.props.children
  }
}

export function Zone<P extends object>({ fillers, props }: { fillers: readonly Filler<P>[]; props: P }) {
  const filler = fillers.at(-1)
  if (!filler) return null
  const Filled: ComponentType<P> = filler.component
  return (
    <Boundary key={filler.name} name={filler.name}>
      <Filled {...props} />
    </Boundary>
  )
}
