const ua = typeof navigator === "undefined" ? "" : navigator.userAgent
const touchPoints = typeof navigator === "undefined" ? 0 : navigator.maxTouchPoints

export function isIos(agent: string, touch: number): boolean {
  return /iPhone|iPad|iPod/.test(agent) || (/Mac/.test(agent) && touch > 1)
}

export function isAndroid(agent: string): boolean {
  return /Android/.test(agent)
}

export const IS_IOS = isIos(ua, touchPoints)
export const IS_ANDROID = isAndroid(ua)
export const IS_MAC = !IS_IOS && /Mac/.test(ua)
export const MOBILE_OS_NAME = IS_ANDROID ? "Android" : "iOS"

export function isMobileMode(
  search: string = typeof window === "undefined" ? "" : window.location.search,
  ios: boolean = IS_IOS,
  android: boolean = IS_ANDROID,
): boolean {
  if (ios || android) return true
  return new URLSearchParams(search).get("mobile") === "1"
}

export const IS_MOBILE = isMobileMode()
