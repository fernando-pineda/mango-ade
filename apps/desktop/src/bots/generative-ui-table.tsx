import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from "@/components/base/table/table"

export function DataTable({ title, columns, rows }: { title?: string; columns: readonly string[]; rows: readonly (readonly string[])[] }) {
  return (
    <section className="flex min-w-0 flex-col gap-2" data-ui="table">
      {title === undefined ? null : <h3 className="text-body-2-medium text-text-primary">{title}</h3>}
      <div className="max-w-full overflow-x-auto rounded-2xl border border-separator-border bg-background-primary-default">
        <Table aria-label={title ?? "Table"} size="sm">
          <TableHeader>
            {columns.map((column, index) => (
              <TableColumn key={`${column}-${String(index)}`} isRowHeader={index === 0}>
                {column}
              </TableColumn>
            ))}
          </TableHeader>
          <TableBody>
            {rows.map((row, rowIndex) => (
              <TableRow key={String(rowIndex)}>
                {columns.map((column, index) => (
                  <TableCell key={`${column}-${String(index)}`}>{row[index] ?? ""}</TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </section>
  )
}
