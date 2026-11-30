import { useEffect, useEffectEvent, useMemo, useState } from "react"

import { loadTransfers, onTransfer, removeTransfer, type Transfer } from "@/lib/ipc"
import { report } from "@/lib/report"

export function isFinished(transfer: Transfer): boolean {
  return transfer.state.kind === "done" || transfer.state.kind === "failed"
}

export function useTransfers(onUploaded: (transfer: Transfer) => void) {
  const [byId, setById] = useState<ReadonlyMap<number, Transfer>>(new Map())
  const uploaded = useEffectEvent(onUploaded)

  useEffect(() => {
    let current = true
    const unlisten = onTransfer((transfer) => {
      if (!current) return
      setById((known) => new Map(known).set(transfer.id, transfer))
      if (transfer.direction === "upload" && transfer.state.kind === "done") uploaded(transfer)
    })
    unlisten
      .then(loadTransfers)
      .then((loaded) => {
        if (!current) return
        setById((known) => {
          const merged = new Map(known)
          for (const transfer of loaded) if (!merged.has(transfer.id)) merged.set(transfer.id, transfer)
          return merged
        })
      })
      .catch(report)
    return () => {
      current = false
      void unlisten.then((stop) => {
        stop()
      })
    }
  }, [])

  const transfers = useMemo(() => [...byId.values()].toSorted((a, b) => b.id - a.id), [byId])

  const remove = async (ids: readonly number[]) => {
    await Promise.all(ids.map((id) => removeTransfer(id)))
    setById((known) => {
      const left = new Map(known)
      for (const id of ids) left.delete(id)
      return left
    })
  }

  return { transfers, remove }
}
