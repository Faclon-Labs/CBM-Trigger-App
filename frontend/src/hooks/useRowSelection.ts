import { useCallback, useMemo, useState } from 'react'
import type { DeviceInventoryRow } from '../services/cbmParser'

export interface RowSelection {
  /** Selected devIDs, restricted to the currently visible (filtered) rows. */
  selected: Set<string>
  toggle: (devID: string) => void
  toggleAll: () => void
  /** Select or deselect a specific set of devIDs (page select-all). */
  setMany: (devIDs: string[], on: boolean) => void
  clear: () => void
  isAllSelected: boolean
  isIndeterminate: boolean
}

/**
 * Row selection over the FILTERED rows — hidden rows are never part of the
 * effective selection, so bulk actions can't touch what the user can't see.
 */
export function useRowSelection(filteredRows: DeviceInventoryRow[]): RowSelection {
  const [raw, setRaw] = useState<Set<string>>(new Set())

  const visible = useMemo(() => new Set(filteredRows.map((r) => r.devID)), [filteredRows])
  const selected = useMemo(
    () => new Set([...raw].filter((id) => visible.has(id))),
    [raw, visible],
  )

  const toggle = useCallback((devID: string) => {
    setRaw((current) => {
      const next = new Set(current)
      if (next.has(devID)) next.delete(devID)
      else next.add(devID)
      return next
    })
  }, [])

  const isAllSelected = filteredRows.length > 0 && selected.size === filteredRows.length
  const isIndeterminate = selected.size > 0 && !isAllSelected

  const toggleAll = useCallback(() => {
    setRaw(isAllSelected ? new Set() : new Set(filteredRows.map((r) => r.devID)))
  }, [isAllSelected, filteredRows])

  const setMany = useCallback((devIDs: string[], on: boolean) => {
    setRaw((current) => {
      const next = new Set(current)
      for (const id of devIDs) {
        if (on) next.add(id)
        else next.delete(id)
      }
      return next
    })
  }, [])

  const clear = useCallback(() => setRaw(new Set()), [])

  return { selected, toggle, toggleAll, setMany, clear, isAllSelected, isIndeterminate }
}
