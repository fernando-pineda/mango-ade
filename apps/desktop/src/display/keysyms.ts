const NAMED: Record<string, number> = {
  Backspace: 0xff08,
  Tab: 0xff09,
  Enter: 0xff0d,
  Escape: 0xff1b,
  Delete: 0xffff,
  Home: 0xff50,
  ArrowLeft: 0xff51,
  ArrowUp: 0xff52,
  ArrowRight: 0xff53,
  ArrowDown: 0xff54,
  PageUp: 0xff55,
  PageDown: 0xff56,
  End: 0xff57,
  Insert: 0xff63,
  ContextMenu: 0xff67,
  CapsLock: 0xffe5,
}

const BY_CODE: Record<string, number> = {
  ShiftLeft: 0xffe1,
  ShiftRight: 0xffe2,
  ControlLeft: 0xffe3,
  ControlRight: 0xffe4,
  AltLeft: 0xffe9,
  AltRight: 0xffea,
  MetaLeft: 0xffeb,
  MetaRight: 0xffec,
}

const CONTROL_L = 0xffe3
const F1 = 0xffbe
const UNICODE = 0x1000000

export function keysymOf(event: Pick<KeyboardEvent, "key" | "code">, mac: boolean): number | null {
  if (mac && event.key === "Meta") return CONTROL_L
  const byCode = BY_CODE[event.code]
  if (byCode !== undefined) return byCode
  const named = NAMED[event.key]
  if (named !== undefined) return named
  const fn = /^F([1-9]|1[0-2])$/.exec(event.key)
  if (fn) return F1 + Number(fn[1]) - 1
  const point = event.key.codePointAt(0)
  if (point === undefined || event.key.length !== String.fromCodePoint(point).length) return null
  return point <= 0xff ? point : UNICODE + point
}
