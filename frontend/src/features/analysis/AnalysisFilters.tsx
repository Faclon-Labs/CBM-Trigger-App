import { useState } from 'react'
import { Activity, Factory, GitBranch, MailOpen, TriangleAlert, Wrench } from 'lucide-react'
import { Button } from '@faclon-labs/design-sdk/Button'
import { SearchInput } from '@faclon-labs/design-sdk/SearchInput'
import { SelectInput } from '@faclon-labs/design-sdk/SelectInput'
import { ActionListItem } from '@faclon-labs/design-sdk/ActionListItem'
import { Tag } from '@faclon-labs/design-sdk/Tag'
import { CBM_CONFIG, CBM_LEVELS, type CbmLevel, type CbmSensorKey } from '../../config/cbm'
import { countActiveFilters, EMPTY_ANALYSIS_FILTERS, type AnalysisFilters, type EscalationFilter, type ReadFilter } from './analytics'
import { ESCALATION_LABELS, filterChips, READ_LABELS } from './filterChips'
import { formatCount } from './format'

interface AnalysisFiltersProps {
  filters: AnalysisFilters
  setFilters: React.Dispatch<React.SetStateAction<AnalysisFilters>>
  areaOptions: string[]
  assetTypeOptions: string[]
  /** Incidents matching the filters vs every incident in the window. */
  matched: number
  windowTotal: number
}

/**
 * Filter card (Trigger Management's toolbar): free-text search over device /
 * area / asset / sensor, the dimension selects, and a chip row with the
 * match count and Clear all. The only place the page is filtered — chart
 * clicks show details instead.
 */
export function AnalysisFiltersBar({
  filters,
  setFilters,
  areaOptions,
  assetTypeOptions,
  matched,
  windowTotal,
}: AnalysisFiltersProps) {
  const [areaOpen, setAreaOpen] = useState(false)
  const toggleArea = (area: string) =>
    setFilters((f) => ({
      ...f,
      areas: f.areas.includes(area) ? f.areas.filter((a) => a !== area) : [...f.areas, area],
    }))
  const chips = filterChips(filters, setFilters)
  const active = countActiveFilters(filters)

  return (
    <div className="filter-toolbar analysis-filters" data-testid="analysis-filters">
      <div className="filter-toolbar-row">
        <div className="filter-search" data-testid="analysis-search">
          <SearchInput
            label="Search"
            placeholder="Search devices…"
            inputValue={filters.search}
            onInputChange={(value: string) => setFilters((f) => ({ ...f, search: value }))}
            showSearchIcon
            showClearButton
            onClearButtonClicked={() => setFilters((f) => ({ ...f, search: '' }))}
            showDropdown={false}
            accessibilityLabel="Search alerts by device, area, asset or sensor"
          />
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
          <SelectInput label="Asset type" placeholder="All" leadingIcon={<Wrench size={15} />} value={filters.assetType ?? 'All'}>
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
            value={filters.sensor ? CBM_CONFIG.sensors[filters.sensor].label : 'All'}
          >
            <ActionListItem
              selectionType="Single"
              title="All sensors"
              isSelected={filters.sensor === null}
              onClick={() => setFilters((f) => ({ ...f, sensor: null }))}
            />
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
            label="Severity"
            leadingIcon={<TriangleAlert size={15} />}
            value={filters.severity ? CBM_CONFIG.severity[filters.severity].label : 'All'}
          >
            <ActionListItem
              selectionType="Single"
              title="All"
              isSelected={filters.severity === null}
              onClick={() => setFilters((f) => ({ ...f, severity: null }))}
            />
            {CBM_LEVELS.map((level) => (
              <ActionListItem
                key={level}
                selectionType="Single"
                title={CBM_CONFIG.severity[level].label}
                isSelected={filters.severity === level}
                onClick={() => setFilters((f) => ({ ...f, severity: level as CbmLevel }))}
              />
            ))}
          </SelectInput>
        </div>

        <div className="filter-field">
          <SelectInput label="Acknowledgment" leadingIcon={<MailOpen size={15} />} value={READ_LABELS[filters.read]}>
            {(Object.keys(READ_LABELS) as ReadFilter[]).map((state) => (
              <ActionListItem
                key={state}
                selectionType="Single"
                title={READ_LABELS[state]}
                isSelected={filters.read === state}
                onClick={() => setFilters((f) => ({ ...f, read: state }))}
              />
            ))}
          </SelectInput>
        </div>

        <div className="filter-field">
          <SelectInput label="Escalation" leadingIcon={<GitBranch size={15} />} value={ESCALATION_LABELS[filters.escalation]}>
            {(Object.keys(ESCALATION_LABELS) as EscalationFilter[]).map((state) => (
              <ActionListItem
                key={state}
                selectionType="Single"
                title={ESCALATION_LABELS[state]}
                isSelected={filters.escalation === state}
                onClick={() => setFilters((f) => ({ ...f, escalation: state }))}
              />
            ))}
          </SelectInput>
        </div>
      </div>

      {active > 0 && (
        <div className="filter-active-chips" data-testid="analysis-active-filters">
          {chips.map((chip) => (
            <Tag key={chip.key} label={chip.label} onDismiss={chip.onDismiss} />
          ))}
          <span className="filter-clear-chip" data-testid="filters-clear-all">
            <Button size="Small" label="Clear all" onClick={() => setFilters(EMPTY_ANALYSIS_FILTERS)} />
          </span>
          <span className="filter-match" data-testid="filter-match">
            {formatCount(matched)} of {formatCount(windowTotal)} incidents
          </span>
        </div>
      )}
    </div>
  )
}
