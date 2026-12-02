import { useEffect, useRef, useState } from 'react'
import { Activity, Factory, Settings2, Workflow, Wrench } from 'lucide-react'
import { SearchInput } from '@faclon-labs/design-sdk/SearchInput'
import { SelectInput } from '@faclon-labs/design-sdk/SelectInput'
import { ActionListItem } from '@faclon-labs/design-sdk/ActionListItem'
import { SwitchButtonGroup, SwitchButtonBase } from '@faclon-labs/design-sdk/SwitchButton'
import { Button } from '@faclon-labs/design-sdk/Button'
import { Tag } from '@faclon-labs/design-sdk/Tag'
import { CBM_CONFIG, type CbmSensorKey } from '../../config/cbm'
import type {
  ConfigStatusFilter,
  EscalationStatusFilter,
  InventoryFilters,
} from '../../hooks/useInventoryFilters'

/** Table shape: one row per device, or one row per device cluster. */
export type InventoryViewMode = 'devices' | 'clusters'

interface FilterToolbarProps {
  filters: InventoryFilters
  setFilters: React.Dispatch<React.SetStateAction<InventoryFilters>>
  clearFilters: () => void
  areaOptions: string[]
  /** [] = the Asset Type dimension is disabled in Settings. */
  assetTypeOptions: string[]
  /** Device ↔ Cluster switch lives here (right end of the filter row). */
  viewMode: InventoryViewMode
  onViewModeChange: (mode: InventoryViewMode) => void
}

const CONFIG_STATUS_LABELS: Record<Exclude<ConfigStatusFilter, 'all'>, string> = {
  configured: 'Configured',
  unconfigured: 'Not configured',
}

const ESCALATION_STATUS_LABELS: Record<Exclude<EscalationStatusFilter, 'all'>, string> = {
  complete: 'Complete',
  missing: 'Missing escalation',
}

/**
 * The professional filter surface above the table: search, dimension and
 * policy-state filters, and removable chips for everything active.
 */
export function FilterToolbar({
  filters,
  setFilters,
  clearFilters,
  areaOptions,
  assetTypeOptions,
  viewMode,
  onViewModeChange,
}: FilterToolbarProps) {
  const [areaOpen, setAreaOpen] = useState(false)
  const searchRef = useRef<{ focus: () => void } | null>(null)

  // "/" focuses the search from anywhere outside an input (mockup shortcut).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== '/') return
      const target = event.target as HTMLElement
      if (target.closest('input, textarea, [contenteditable]')) return
      event.preventDefault()
      searchRef.current?.focus()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  const toggleArea = (area: string) => {
    setFilters((f) => ({
      ...f,
      areas: f.areas.includes(area) ? f.areas.filter((a) => a !== area) : [...f.areas, area],
    }))
  }

  /** Enter commits the typed term as a chip; each chip narrows further. */
  const commitSearchTerm = (value: string) => {
    const term = value.trim()
    if (!term) return
    setFilters((f) => ({
      ...f,
      search: '',
      searchTerms: f.searchTerms.some((t) => t.toLowerCase() === term.toLowerCase())
        ? f.searchTerms
        : [...f.searchTerms, term],
    }))
  }

  const chips: { key: string; label: string; onDismiss: () => void }[] = []
  for (const term of filters.searchTerms) {
    chips.push({
      key: `term:${term}`,
      label: `“${term}”`,
      onDismiss: () =>
        setFilters((f) => ({ ...f, searchTerms: f.searchTerms.filter((t) => t !== term) })),
    })
  }
  for (const area of filters.areas) {
    chips.push({ key: `area:${area}`, label: `Area: ${area}`, onDismiss: () => toggleArea(area) })
  }
  if (filters.assetType && assetTypeOptions.length > 0) {
    chips.push({
      key: 'assetType',
      label: `Asset: ${filters.assetType}`,
      onDismiss: () => setFilters((f) => ({ ...f, assetType: null })),
    })
  }
  if (filters.configStatus !== 'all') {
    chips.push({
      key: 'configStatus',
      label: CONFIG_STATUS_LABELS[filters.configStatus],
      onDismiss: () => setFilters((f) => ({ ...f, configStatus: 'all' })),
    })
  }
  if (filters.escalationStatus !== 'all') {
    chips.push({
      key: 'escalationStatus',
      label: ESCALATION_STATUS_LABELS[filters.escalationStatus],
      onDismiss: () => setFilters((f) => ({ ...f, escalationStatus: 'all' })),
    })
  }
  const unit = CBM_CONFIG.sensors[filters.sensor].defaultUnit
  for (const value of filters.warningLimits) {
    chips.push({
      key: `warn:${value}`,
      label: `Warning: ${value == null ? 'No limit' : `${value} ${unit}`}`,
      onDismiss: () =>
        setFilters((f) => ({ ...f, warningLimits: f.warningLimits.filter((v) => v !== value) })),
    })
  }
  for (const value of filters.criticalLimits) {
    chips.push({
      key: `crit:${value}`,
      label: `Critical: ${value == null ? 'No limit' : `${value} ${unit}`}`,
      onDismiss: () =>
        setFilters((f) => ({ ...f, criticalLimits: f.criticalLimits.filter((v) => v !== value) })),
    })
  }

  return (
    <div className="filter-toolbar" data-testid="inventory-filters">
      <div className="filter-toolbar-row">
        <div className="filter-search">
          <SearchInput
            ref={searchRef as never}
            label="Search"
            placeholder="Search devices…"
            inputValue={filters.search}
            onInputChange={(value: string) => setFilters((f) => ({ ...f, search: value }))}
            onSubmit={commitSearchTerm}
            showSearchIcon
            showClearButton
            onClearButtonClicked={() => setFilters((f) => ({ ...f, search: '' }))}
            isOpen={false}
            onOpenChange={() => {}}
          />
          <span className="filter-search-kbd" aria-hidden="true">
            /
          </span>
        </div>

        <div className="filter-field">
          <SelectInput
            label="Area"
            placeholder="All areas"
            leadingIcon={<Factory size={15} />}
            multiType="multiple"
            searchable
            isOpen={areaOpen}
            onOpenChange={setAreaOpen}
            tags={filters.areas.map((area) => ({ label: area, onDismiss: () => toggleArea(area) }))}
            maxVisibleTags={1}
          >
            {areaOptions.length === 0 ? (
              <ActionListItem title="No areas found" isDisabled />
            ) : (
              areaOptions.map((area) => (
                <ActionListItem
                  key={area}
                  selectionType="Multiple"
                  title={area}
                  isSelected={filters.areas.includes(area)}
                  onClick={() => toggleArea(area)}
                />
              ))
            )}
          </SelectInput>
        </div>

        {assetTypeOptions.length > 0 && (
        <div className="filter-field">
          <SelectInput
            label="Asset Type"
            placeholder="All"
            leadingIcon={<Wrench size={15} />}
            value={filters.assetType ?? 'All'}
          >
            <ActionListItem
              selectionType="Single"
              title="All"
              isSelected={filters.assetType === null}
              onClick={() => setFilters((f) => ({ ...f, assetType: null }))}
            />
            {assetTypeOptions.map((type) => (
              <ActionListItem
                key={type}
                selectionType="Single"
                title={type}
                isSelected={filters.assetType === type}
                onClick={() => setFilters((f) => ({ ...f, assetType: type }))}
              />
            ))}
          </SelectInput>
        </div>
        )}

        <div className="filter-field">
          <SelectInput
            label="Sensor"
            leadingIcon={<Activity size={15} />}
            value={CBM_CONFIG.sensors[filters.sensor].label}
          >
            {CBM_CONFIG.sensorOrder.map((key) => (
              <ActionListItem
                key={key}
                selectionType="Single"
                title={CBM_CONFIG.sensors[key].label}
                isSelected={filters.sensor === key}
                onClick={() => setFilters((f) => ({ ...f, sensor: key as CbmSensorKey }))}
              />
            ))}
          </SelectInput>
        </div>

        <div className="filter-field">
          <SelectInput
            label="Configuration"
            leadingIcon={<Settings2 size={15} />}
            value={filters.configStatus === 'all' ? 'All' : CONFIG_STATUS_LABELS[filters.configStatus]}
          >
            <ActionListItem
              selectionType="Single"
              title="All"
              isSelected={filters.configStatus === 'all'}
              onClick={() => setFilters((f) => ({ ...f, configStatus: 'all' }))}
            />
            {(Object.keys(CONFIG_STATUS_LABELS) as Exclude<ConfigStatusFilter, 'all'>[]).map(
              (status) => (
                <ActionListItem
                  key={status}
                  selectionType="Single"
                  title={CONFIG_STATUS_LABELS[status]}
                  isSelected={filters.configStatus === status}
                  onClick={() => setFilters((f) => ({ ...f, configStatus: status }))}
                />
              ),
            )}
          </SelectInput>
        </div>

        <div className="filter-field">
          <SelectInput
            label="Escalation"
            leadingIcon={<Workflow size={15} />}
            value={
              filters.escalationStatus === 'all'
                ? 'All'
                : ESCALATION_STATUS_LABELS[filters.escalationStatus]
            }
          >
            <ActionListItem
              selectionType="Single"
              title="All"
              isSelected={filters.escalationStatus === 'all'}
              onClick={() => setFilters((f) => ({ ...f, escalationStatus: 'all' }))}
            />
            {(
              Object.keys(ESCALATION_STATUS_LABELS) as Exclude<EscalationStatusFilter, 'all'>[]
            ).map((status) => (
              <ActionListItem
                key={status}
                selectionType="Single"
                title={ESCALATION_STATUS_LABELS[status]}
                isSelected={filters.escalationStatus === status}
                onClick={() => setFilters((f) => ({ ...f, escalationStatus: status }))}
              />
            ))}
          </SelectInput>
        </div>

        <div className="filter-viewmode" data-testid="view-tabs">
          <SwitchButtonGroup>
            <SwitchButtonBase
              type="Text"
              label="Device"
              isActive={viewMode === 'devices'}
              onClick={() => onViewModeChange('devices')}
            />
            <SwitchButtonBase
              type="Text"
              label="Cluster"
              isActive={viewMode === 'clusters'}
              onClick={() => onViewModeChange('clusters')}
            />
          </SwitchButtonGroup>
        </div>
      </div>

      {chips.length > 0 && (
        <div className="filter-active-chips" data-testid="active-filters">
          {chips.map((chip) => (
            <Tag key={chip.key} label={chip.label} onDismiss={chip.onDismiss} />
          ))}
          <span className="filter-clear-chip">
            <Button size="Small" label="Clear all" onClick={clearFilters} />
          </span>
        </div>
      )}
    </div>
  )
}
