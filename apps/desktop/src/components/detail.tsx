import "./components.css"

export function Detail({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt className="detail-label">{label}</dt>
      <dd className="detail-value">{value}</dd>
    </>
  )
}
