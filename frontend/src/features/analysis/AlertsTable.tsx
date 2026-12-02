import { useEffect, useMemo, useState } from 'react'
import { getUiSettingsSnapshot } from '../../services/uiSettings'
import { ArrowDown, ArrowUp, ArrowUpDown, Clock3, Download, Ellipsis } from 'lucide-react'
import { Button } from '@faclon-labs/design-sdk/Button'
import { Checkbox } from '@faclon-labs/design-sdk/Checkbox'
import { Pagination } from '@faclon-labs/design-sdk/Pagination'
import { SearchInput } from '@faclon-labs/design-sdk/SearchInput'
import { CBM_CONFIG, type CbmSensorKey } from '../../config/cbm'
import { AnalysisCard, MenuButton } from './AnalysisCard'
import type { AlertRow } from './analytics'
import { formatCount, formatDateTime, formatDurationMs } from './format'

interface AlertsTableProps {
  rows: AlertRow[]
  loading?: boolean
  /** Human summary of the active page filters, for the result line. */
  filterSummary: string | null
  /** Acknowledge controls render only once the platform request is known. */
  ackConfigured: boolean
  onAcknowledge: (ids: string[]) => Promise<void>
  onExport: () => void
  onOpenDevice: (devID: string, sensor: CbmSensorKey) => void
  onOpenAlert: (row: AlertRow) => void
}

type SortKey = 'time' | 'device' | 'area' | 'assetType' | 'sensor' | 'severity' | 'level' | 'duration' | 'ack'
type SortDir = 'asc' | 'desc'

const PAGE_SIZES = [25, 50, 100]
const SEVERITY_RANK: Record<string, number> = { critical: 2, warning: 1 }

const COLUMNS: { key: SortKey | 'message'; label: string; sortable: boolean }[] = [
  { key: 'time', label: 'Time', sortable: true },
  { key: 'device', label: 'Device', sortable: true },
  { key: 'area', label: 'Area', sortable: true },
  { key: 'assetType', label: 'Asset type', sortable: true },
  { key: 'sensor', label: 'Sensor', sortable: true },
  { key: 'severity', label: 'Severity', sortable: true },
  { key: 'level', label: 'Escalation', sortable: true },
  { key: 'duration', label: 'Duration', sortable: true },
  { key: 'ack', label: 'Acknowledged', sortable: true },
  { key: 'message', label: 'Message', sortable: false },
]

function compare(a: AlertRow, b: AlertRow, key: SortKey): number {
  switch (key) {
    case 'time':
      return a.at - b.at
    case 'device':
      return a.device.devName.localeCompare(b.device.devName)
    case 'area':
      return a.device.area.localeCompare(b.device.area)
    case 'assetType':
      return a.device.assetType.localeCompare(b.device.assetType)
    case 'sensor':
      return (a.sensor ?? '').localeCompare(b.sensor ?? '')
    case 'severity':
      return (SEVERITY_RANK[a.severity ?? ''] ?? 0) - (SEVERITY_RANK[b.severity ?? ''] ?? 0)
    case 'level':
      return a.level - b.level
    case 'duration':
      return (a.durationMs ?? -1) - (b.durationMs ?? -1)
    case 'ack':
      return Number(a.isRead) - Number(b.isRead)
  }
}

/**
 * Every incident in the window that passes the page filters: searchable,
 * sortable, paged client-side. A row opens the detail drawer; the row menu
 * also jumps to the device's policy in Trigger Management.
 */
export function AlertsTable({
  rows,
  loading,
  filterSummary,
  ackConfigured,
  onAcknowledge,
  onExport,
  onOpenDevice,
  onOpenAlert,
}: AlertsTableProps) {
  const [search, setSearch] = useState('')
  const [sortKey, setSortKey] = useState<SortKey>('time')
  const [sortDir, setSortDir] = useState<SortDir>('desc')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(PAGE_SIZES[0])
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [acking, setAcking] = useState(false)

  const searched = useMemo(() => {
    const term = search.trim().toLowerCase()
    if (!term) return rows
    return rows.filter(
      (row) =>
        row.device.devName.toLowerCase().includes(term) ||
        row.devID.toLowerCase().includes(term) ||
        row.message.toLowerCase().includes(term) ||
        row.device.area.toLowerCase().includes(term) ||
        row.device.assetName.toLowerCase().includes(term),
    )
  }, [rows, search])

  const sorted = useMemo(() => {
    const list = [...searched]
    list.sort((a, b) => {
      const c = compare(a, b, sortKey)
      return (sortDir === 'asc' ? c : -c) || b.at - a.at
    })
    return list
  }, [searched, sortKey, sortDir])

  const totalPages = Math.max(1, Math.ceil(sorted.length / pageSize))
  const safePage = Math.min(page, totalPages)
  const start = (safePage - 1) * pageSize
  const shown = sorted.slice(start, start + pageSize)

  // A changed result set restarts at page 1 and drops stale selections.
  useEffect(() => {
    setPage(1)
  }, [rows, search, sortKey, sortDir, pageSize])
  useEffect(() => {
    setSelected((prev) => {
      const ids = new Set(rows.map((r) => r.id))
      const next = new Set([...prev].filter((id) => ids.has(id)))
      return next.size === prev.size ? prev : next
    })
  }, [rows])

  const toggleSort = (key: SortKey) => {
    if (key === sortKey) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))
    else {
      setSortKey(key)
      setSortDir(key === 'time' || key === 'severity' || key === 'duration' ? 'desc' : 'asc')
    }
  }
  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  const acknowledge = async () => {
    const ids = rows.filter((row) => selected.has(row.id)).flatMap((row) => row.ids)
    if (ids.length === 0) return
    setAcking(true)
    try {
      await onAcknowledge(ids)
      setSelected(new Set())
    } finally {
      setAcking(false)
    }
  }

  // "Other" platform events sit in the table but are not alerts, so the
  // count says "entries" whenever one is present (the KPIs count incidents only).
  const others = sorted.filter((row) => row.kind !== 'alert').length
  const noun = (n: number) => (others > 0 ? (n === 1 ? 'entry' : 'entries') : n === 1 ? 'incident' : 'incidents')
  const resultLine =
    sorted.length === 0
      ? search
        ? `No incidents match “${search}”`
        : 'No incidents'
      : `Showing ${formatCount(start + 1)}–${formatCount(Math.min(start + pageSize, sorted.length))} of ${formatCount(sorted.length)} ${noun(sorted.length)}${
          others > 0 ? ` (${formatCount(sorted.length - others)} incident${sorted.length - others === 1 ? '' : 's'}, ${others} other platform event${others === 1 ? '' : 's'})` : ''
        }`

  return (
    <AnalysisCard
      icon={Clock3}
      tone="blue"
      title="Alert log"
      note={
        <span data-testid="alerts-count">
          {resultLine}
          {filterSummary ? ` · ${filterSummary}` : ''}
          {search && sorted.length > 0 ? ` · matching “${search}”` : ''}
        </span>
      }
      className="span-12 alerts-card"
      testId="alerts-table-card"
      actions={
        <>
          <div className="alerts-search" data-testid="alerts-search">
            <SearchInput
              label="Search alerts"
              placeholder="Search alerts…"
              inputValue={search}
              onInputChange={(value: string) => setSearch(value)}
              showSearchIcon
              showClearButton
              onClearButtonClicked={() => setSearch('')}
              showDropdown={false}
              accessibilityLabel="Search alerts"
            />
          </div>
          {ackConfigured && (
            <Button
              size="Small"
              variant="Secondary"
              label={`Acknowledge${selected.size > 0 ? ` (${selected.size})` : ''}`}
              isDisabled={selected.size === 0 || acking}
              onClick={acknowledge}
              data-testid="acknowledge-selected"
            />
          )}
          <Button
            size="Small"
            variant="Secondary"
            label="Export"
            leadingIcon={<Download size={14} />}
            isDisabled={rows.length === 0}
            onClick={onExport}
            data-testid="export-alerts"
          />
        </>
      }
    >
      {loading ? (
        <div className="skeleton-table" aria-busy="true" aria-label="Loading alerts" data-testid="alerts-loading">
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i} className="skeleton-row">
              <span className="skeleton-block skeleton-sm" />
              <span className="skeleton-block skeleton-lg" />
              <span className="skeleton-block skeleton-md" />
              <span className="skeleton-block skeleton-sm" />
            </div>
          ))}
        </div>
      ) : sorted.length === 0 ? (
        <p className="tile-empty" data-testid="alerts-empty">
          {search ? 'No alerts match the search. Clear it to see every alert in scope.' : 'No alerts match the current filters.'}
        </p>
      ) : (
        <>
          <div className="an-table-scroll alerts-scroll">
            <table className="an-table alerts-table" data-testid="alerts-table">
              <thead>
                <tr>
                  {ackConfigured && <th scope="col" className="alerts-col-select" />}
                  {COLUMNS.filter(
                    (c) => c.key !== 'assetType' || getUiSettingsSnapshot().assetTypeEnabled,
                  ).map((column) => (
                    <th
                      key={column.key}
                      scope="col"
                      aria-sort={
                        column.sortable && column.key === sortKey ? (sortDir === 'asc' ? 'ascending' : 'descending') : undefined
                      }
                      className={`col-left${column.key === 'message' ? ' alerts-col-message' : ''}`}
                      title={column.key === 'duration' ? 'Time above the limit before the alert fired' : undefined}
                    >
                      {column.sortable ? (
                        <button
                          type="button"
                          className={`sort-button${column.key === sortKey ? ' is-active' : ''}`}
                          onClick={() => toggleSort(column.key as SortKey)}
                          data-testid={`sort-${column.key}`}
                        >
                          {column.label}
                          {column.key === sortKey ? (
                            sortDir === 'asc' ? (
                              <ArrowUp size={12} aria-hidden="true" />
                            ) : (
                              <ArrowDown size={12} aria-hidden="true" />
                            )
                          ) : (
                            <ArrowUpDown size={12} aria-hidden="true" className="sort-idle" />
                          )}
                        </button>
                      ) : (
                        column.label
                      )}
                    </th>
                  ))}
                  <th scope="col" className="alerts-col-open">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {shown.map((row) => (
                  <tr
                    key={row.id}
                    className="alert-row"
                    data-testid="alert-row"
                    data-severity={row.severity ?? 'other'}
                    onClick={() => onOpenAlert(row)}
                  >
                    {ackConfigured && (
                      <td className="alerts-col-select" onClick={(event) => event.stopPropagation()}>
                        {!row.isRead && (
                          <Checkbox
                            size="Small"
                            checked={selected.has(row.id)}
                            onChange={() => toggle(row.id)}
                            aria-label={`Select alert for ${row.device.devName}`}
                          />
                        )}
                      </td>
                    )}
                    <td className="alerts-time col-left">{formatDateTime(row.at)}</td>
                    <td className="alerts-device col-left">
                      <button
                        type="button"
                        className="link-button alerts-device-name"
                        onClick={(event) => {
                          event.stopPropagation()
                          onOpenAlert(row)
                        }}
                        title="View alert details"
                      >
                        {row.device.devName}
                      </button>
                    </td>
                    <td className="col-left">{row.device.area}</td>
                    {getUiSettingsSnapshot().assetTypeEnabled && (
                      <td className="col-left">{row.device.assetType}</td>
                    )}
                    <td className="col-left">{row.sensor ? CBM_CONFIG.sensors[row.sensor].label : '—'}</td>
                    <td>
                      <span className={`sev-pill is-${row.severity ?? 'other'}`}>
                        {row.severity ? CBM_CONFIG.severity[row.severity].label : 'Other'}
                      </span>
                    </td>
                    <td>{row.level > 0 ? <span className="esc-pill">L{row.level}</span> : <span className="muted">—</span>}</td>
                    <td className="alerts-duration">{formatDurationMs(row.durationMs)}</td>
                    <td>
                      <span className={`ack-state${row.isRead ? ' is-read' : ''}`}>
                        <span className="ack-dot" aria-hidden="true" />
                        {row.isRead ? 'Acknowledged' : 'Unacknowledged'}
                      </span>
                    </td>
                    <td className="alerts-message col-left" title={row.message}>
                      {row.message}
                    </td>
                    <td className="alerts-col-open">
                      <MenuButton
                        icon={Ellipsis}
                        label={`Actions for ${row.device.devName}`}
                        items={[
                          { label: 'View details', onSelect: () => onOpenAlert(row) },
                          ...(row.sensor && row.device.known
                            ? [{ label: 'Open in Trigger Management', onSelect: () => onOpenDevice(row.devID, row.sensor as CbmSensorKey) }]
                            : []),
                        ]}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {(sorted.length > PAGE_SIZES[0] || totalPages > 1) && (
            <div className="alerts-footer" data-testid="alerts-pagination">
              <Pagination
                totalPages={totalPages}
                currentPage={safePage}
                onPageChange={(next: number) => setPage(next)}
                showPageSizePicker
                pageSize={pageSize}
                pageSizeOptions={PAGE_SIZES}
                pageSizeLabel="rows / page"
                onPageSizeChange={(size: number) => setPageSize(size)}
                showLabel
                variant="default"
              />
            </div>
          )}
        </>
      )}
    </AnalysisCard>
  )
}
