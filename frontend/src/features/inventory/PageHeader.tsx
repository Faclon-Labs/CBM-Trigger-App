import { useEffect, useState } from 'react'
import { History, RefreshCw, Upload } from 'lucide-react'
import { Button } from '@faclon-labs/design-sdk/Button'
import { Spinner } from '@faclon-labs/design-sdk/Spinner'
import { Indicator } from '@faclon-labs/design-sdk/Indicator'
import { Tooltip } from '@faclon-labs/design-sdk/Tooltip'
import type { AlertSaveState } from '../../hooks/useAlertConfig'

interface PageHeaderProps {
  saveState: AlertSaveState
  lastSavedAt: number | null
  isRefreshing: boolean
  onRefresh: () => void
  onOpenImport: () => void
}

function relativeTime(timestamp: number, now: number): string {
  const mins = Math.round((now - timestamp) / 60_000)
  if (mins < 1) return 'just now'
  if (mins === 1) return '1 min ago'
  if (mins < 60) return `${mins} mins ago`
  const hours = Math.round(mins / 60)
  return hours === 1 ? '1 hour ago' : `${hours} hours ago`
}

function SaveStatus({ state, lastSavedAt }: { state: AlertSaveState; lastSavedAt: number | null }) {
  // Re-render each minute so the relative time stays honest.
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(timer)
  }, [])

  if (state === 'saving') {
    return <Spinner size="Medium" labelPosition="Right" label="Saving…" />
  }
  if (state === 'error') {
    return <Indicator intent="Negative" label="Save failed" />
  }
  if (lastSavedAt != null) {
    return <Indicator intent="Positive" label={`Last saved ${relativeTime(lastSavedAt, now)}`} />
  }
  return null
}

/**
 * Page header: identity on the left, save status + grouped configuration
 * actions on the right.
 */
export function PageHeader({
  saveState,
  lastSavedAt,
  isRefreshing,
  onRefresh,
  onOpenImport,
}: PageHeaderProps) {
  return (
    <header className="page-header">
      <div className="page-header-identity">
          <h1 className="page-title">CBM Trigger Management</h1>
          <p className="page-subtitle">
            Configure warning thresholds, critical limits and multi-level alert escalation
            policies for condition monitoring devices.
          </p>
        </div>
      <div className="page-header-actions">
        <SaveStatus state={saveState} lastSavedAt={lastSavedAt} />
        <Tooltip bodyText="Changes save to the platform automatically" placement="Bottom">
          <span className="save-history-icon" aria-hidden="true">
            <History size={15} />
          </span>
        </Tooltip>
        <Button
          size="Small"
          label="Bulk Upload"
          leadingIcon={<Upload size={16} />}
          onClick={onOpenImport}
        />
        <Button
          variant="Secondary"
          size="Small"
          label="Refresh"
          leadingIcon={<RefreshCw size={16} />}
          isLoading={isRefreshing}
          onClick={onRefresh}
        />
      </div>
    </header>
  )
}
