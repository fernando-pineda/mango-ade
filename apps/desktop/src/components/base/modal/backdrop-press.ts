export const OUTSIDE_PRESS = "outside-press"

export interface PressStart {
  target: EventTarget
  currentTarget: EventTarget
}

export interface DismissEvent {
  type: string
  detail?: number
}

export function createBackdropPress() {
  let startedOnBackdrop = true

  return {
    start: (event: PressStart) => {
      startedOnBackdrop = event.target === event.currentTarget
    },
    allows: (reason: string, event: DismissEvent) => {
      if (reason !== OUTSIDE_PRESS) return true
      const allowed = startedOnBackdrop || (event.type === "click" && event.detail === 0)
      startedOnBackdrop = true
      return allowed
    },
  }
}
