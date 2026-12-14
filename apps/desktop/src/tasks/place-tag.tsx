export function PlaceTag({ label }: { label: string }) {
  return (
    <span className="shrink-0 text-[11px] text-text-secondary" data-place-tag="">
      {label}
    </span>
  )
}
