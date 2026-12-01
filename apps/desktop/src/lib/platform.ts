const ua = typeof navigator === "undefined" ? "" : navigator.userAgent
const touchPoints = typeof navigator === "undefined" ? 0 : navigator.maxTouchPoints

export const IS_IOS = /iPhone|iPad|iPod/.test(ua) || (/Mac/.test(ua) && touchPoints > 1)
export const IS_MAC = !IS_IOS && /Mac/.test(ua)

export function isMobileMode(
  search: string = typeof window === "undefined" ? "" : window.location.search,
  ios: boolean = IS_IOS,
): boolean {
  if (ios) return true
  return new URLSearchParams(search).get("mobile") === "1"
}

export const IS_MOBILE = isMobileMode()
