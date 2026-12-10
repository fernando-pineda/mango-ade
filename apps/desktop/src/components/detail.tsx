export function Detail({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt className="text-text-secondary">{label}</dt>
      <dd className="truncate tabular-nums">{value}</dd>
    </>
  )
}
