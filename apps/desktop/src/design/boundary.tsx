import { Component, type ReactNode } from "react"

import { Button } from "@/components/base/buttons/button"

type Props = { children: ReactNode; onReset: () => void }

export class CanvasBoundary extends Component<Props, { error: string | null }> {
  override state = { error: null as string | null }

  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error.message : String(error) }
  }

  override render() {
    if (this.state.error === null) return this.props.children
    return (
      <div className="flex size-full flex-col items-center justify-center gap-3 bg-background-tertiary-default p-6 text-center" data-design-crash="" role="alert">
        <span className="text-body-medium text-text-primary">This page could not be drawn</span>
        <span className="max-w-96 text-caption-1-regular text-text-tertiary">{this.state.error}</span>
        <Button
          size="small"
          onClick={() => {
            this.setState({ error: null })
            this.props.onReset()
          }}
        >
          Reload project
        </Button>
      </div>
    )
  }
}
