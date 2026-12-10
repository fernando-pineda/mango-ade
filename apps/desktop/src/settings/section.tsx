export function SectionTitle({ title, detail }: { title: string; detail: string }) {
  return (
    <div className="mb-5 flex flex-col gap-1">
      <h2 className="sr-only">{title}</h2>
      <p className="text-body-regular text-text-secondary">{detail}</p>
    </div>
  )
}
