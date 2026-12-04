const MISTRAL_PATH =
  "M17.143 3.429v3.428h-3.429v3.429h-3.428V6.857H6.857V3.43H3.43v13.714H0v3.428h10.286v-3.428H6.857v-3.429h3.429v3.429h3.429v-3.429h3.428v3.429h-3.428v3.428H24v-3.428h-3.43V3.429z"

const FAL_PATH =
  "M15.477 0c.415 0 .749.338.788.752a7.775 7.775 0 006.985 6.984c.413.04.752.373.752.788v6.952c0 .415-.338.748-.752.788a7.775 7.775 0 00-6.985 6.984c-.04.414-.373.752-.788.752H8.525c-.416 0-.749-.338-.789-.752a7.775 7.775 0 00-6.984-6.984c-.414-.04-.752-.373-.752-.788V8.524c0-.415.338-.748.752-.788A7.775 7.775 0 007.736.752C7.776.338 8.11 0 8.526 0h6.95zM4.819 11.98a7.226 7.226 0 007.223 7.23 7.226 7.226 0 007.223-7.23c0-3.994-3.234-7.23-7.223-7.23a7.227 7.227 0 00-7.223 7.23z"

function Mark({ size, path }: { size: number; path: string }) {
  return (
    <svg aria-hidden="true" fill="currentColor" fillRule="evenodd" height={size} viewBox="0 0 24 24" width={size} xmlns="http://www.w3.org/2000/svg">
      <path d={path} />
    </svg>
  )
}

export function MistralMark({ size }: { size: number }) {
  return <Mark path={MISTRAL_PATH} size={size} />
}

export function FalMark({ size }: { size: number }) {
  return <Mark path={FAL_PATH} size={size} />
}

const ZAI_PATH = "M3 4h18v3.5L8.6 17H21v3H3v-3.5L15.4 7H3z"

export function ZaiMark({ size }: { size: number }) {
  return <Mark path={ZAI_PATH} size={size} />
}
