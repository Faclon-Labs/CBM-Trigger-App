import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { History, Settings, Upload } from 'lucide-react'
import { Button } from '@faclon-labs/design-sdk/Button'
import { Spinner } from '@faclon-labs/design-sdk/Spinner'
import { Indicator } from '@faclon-labs/design-sdk/Indicator'
import { Tooltip } from '@faclon-labs/design-sdk/Tooltip'
import type { AlertSaveState } from '../../hooks/useAlertConfig'
import {
  estimateRemainingMs,
  getSyncState,
  subscribeSyncState,
  type SyncProgress,
} from '../../services/triggerSync'
import { formatRemaining } from './format'

interface PageHeaderProps {
  saveState: AlertSaveState
  lastSavedAt: number | null
  onRetrySync: () => void
  onOpenImport: () => void
  onOpenSettings: () => void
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

/** Status chip (design-sdk token tints): soft background, border, dot. */
function SyncChip({ tone, label }: { tone: 'error' | 'warning' | 'positive'; label: string }) {
  return (
    <span className={`sync-chip sync-chip--${tone}`}>
      <span className="sync-chip-dot" aria-hidden="true" />
      {label}
    </span>
  )
}

/**
 * Progress label + bar of a running sync: "Syncing triggers 13/5680 · 0% ·
 * ~45 min left". Owns a one-second ticker so the remaining-time estimate
 * counts down between write completions; indeterminate while the run is
 * still computing its operations.
 */
function SyncProgressBar({ progress }: { progress: SyncProgress | null }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const { done = 0, total = 0 } = progress ?? {}
  const pct = total > 0 ? Math.round((done / total) * 100) : null
  const remaining = progress && pct != null ? estimateRemainingMs(progress, now) : null
  const label =
    pct == null
      ? 'Syncing triggers…'
      : `Syncing triggers ${done}/${total} · ${pct}%${remaining == null ? '' : ` · ${formatRemaining(remaining)}`}`
  return (
    <div className="sync-progress" data-testid="sync-progress">
      <span className="sync-progress-label">{label}</span>
      <span className={`sync-progress-track${pct == null ? ' is-indeterminate' : ''}`}>
        <span
          className="sync-progress-fill"
          style={pct == null ? undefined : { transform: `scaleX(${pct / 100})` }}
        />
      </span>
    </div>
  )
}

/**
 * Trigger-engine sync status (independent of config persistence). Errors
 * and warnings open a per-issue panel (SyncIssuesDisclosure) on click;
 * the pending state syncs directly on click.
 * Subscribes to the sync store ITSELF so per-op progress ticks during a
 * bulk run re-render only this tiny component, never the page/table.
 */
function TriggerSyncStatus({ onRetry }: { onRetry: () => void }) {
  const state = useSyncExternalStore(subscribeSyncState, getSyncState)
  if (state.status === 'idle') return null
  if (state.status === 'syncing') return <SyncProgressBar progress={state.progress} />
  if (state.status === 'pending') {
    // Detected on load (e.g. an interrupted bulk sync) — engine writes wait
    // for this explicit click; the app never writes just from being opened.
    return (
      <button
        type="button"
        className="sync-status-button"
        onClick={onRetry}
        title="Apply the outstanding trigger updates"
      >
        <SyncChip
          tone="warning"
          label={`${state.pendingOps} trigger update${state.pendingOps === 1 ? '' : 's'} pending — Sync now${
            state.adopted > 0 ? ` · ${state.adopted} existing adopted` : ''
          }`}
        />
      </button>
    )
  }
  if (state.status === 'error') {
    // A halt is not a batch of failures: nothing was written past the point
    // where refs stopped saving, so the label says exactly that.
    const label = state.halted
      ? 'Sync paused — references not saved'
      : state.failedOps > 0
        ? `${state.failedOps} trigger update${state.failedOps === 1 ? '' : 's'} failed`
        : 'Trigger sync failed'
    return (
      <SyncIssuesDisclosure
        tone="error"
        label={label}
        warnings={state.warnings}
        notes={state.notes}
        onRetry={onRetry}
      />
    )
  }
  const adoptedText = state.adopted > 0 ? ` · ${state.adopted} adopted` : ''
  if (state.warnings.length > 0) {
    return (
      <SyncIssuesDisclosure
        tone="warning"
        label={`Triggers synced · ${state.warnings.length} warning${state.warnings.length === 1 ? '' : 's'}${adoptedText}`}
        warnings={state.warnings}
        notes={state.notes}
      />
    )
  }
  if (state.notes.length > 0) {
    return (
      <SyncIssuesDisclosure
        tone="positive"
        label={`Triggers synced${adoptedText || ` · ${state.notes.length} note${state.notes.length === 1 ? '' : 's'}`}`}
        warnings={[]}
        notes={state.notes}
      />
    )
  }
  return <SyncChip tone="positive" label={`Triggers synced${adoptedText}`} />
}

/**
 * Sync issues live behind a click-to-open panel (a hover tooltip cannot
 * hold dozens of run-on warnings): one issue per row, the device/slot
 * prefix bolded, the full list scrollable. Errors keep a Retry action.
 */
function SyncIssuesDisclosure({
  tone,
  label,
  warnings,
  notes = [],
  onRetry,
}: {
  tone: 'error' | 'warning' | 'positive'
  label: string
  warnings: string[]
  /** Informational rows (adoptions…) rendered before the issues. */
  notes?: string[]
  onRetry?: () => void
}) {
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (event: MouseEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [open])

  return (
    <div className="sync-issues-wrap" ref={wrapRef}>
      <button
        type="button"
        className="sync-status-button"
        onClick={() => setOpen((v) => !v)}
        title={open ? undefined : 'Click for details'}
        aria-expanded={open}
        data-testid="sync-issues-toggle"
      >
        <SyncChip tone={tone} label={label} />
      </button>
      {open && (
        <div className="sync-issues-panel" data-testid="sync-issues-panel" role="dialog" aria-label="Trigger sync issues">
          <div className="sync-issues-head">
            <span>
              {warnings.length} issue{warnings.length === 1 ? '' : 's'}
              {notes.length > 0 ? ` · ${notes.length} note${notes.length === 1 ? '' : 's'}` : ''}
            </span>
            {onRetry && (
              <Button
                size="Small"
                label="Retry sync"
                onClick={() => {
                  setOpen(false)
                  onRetry()
                }}
              />
            )}
          </div>
          <ul className="sync-issues-list">
            {notes.map((note, index) => {
              const splitAt = note.indexOf(': ')
              const slot = splitAt > 0 ? note.slice(0, splitAt) : null
              const detail = splitAt > 0 ? note.slice(splitAt + 2) : note
              return (
                <li key={`note-${index}`} className="sync-issues-row sync-issues-row--note">
                  {slot && <span className="sync-issues-slot">{slot}</span>}
                  <span className="sync-issues-detail">{detail}</span>
                </li>
              )
            })}
            {warnings.map((warning, index) => {
              // "{Device channel severity}: {what happened}" — bold the slot.
              const splitAt = warning.indexOf(': ')
              const slot = splitAt > 0 ? warning.slice(0, splitAt) : null
              const detail = splitAt > 0 ? warning.slice(splitAt + 2) : warning
              return (
                <li key={index} className="sync-issues-row">
                  {slot && <span className="sync-issues-slot">{slot}</span>}
                  <span className="sync-issues-detail">{detail}</span>
                </li>
              )
            })}
          </ul>
        </div>
      )}
    </div>
  )
}

/**
 * Page header: identity on the left, save status + grouped configuration
 * actions on the right.
 */
export function PageHeader({
  saveState,
  lastSavedAt,
  onRetrySync,
  onOpenImport,
  onOpenSettings,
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
        <TriggerSyncStatus onRetry={onRetrySync} />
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
        <Tooltip bodyText="App settings" placement="Bottom">
          <button
            type="button"
            className="page-settings-btn"
            data-testid="open-settings"
            aria-label="App settings"
            onClick={onOpenSettings}
          >
            <Settings size={16} />
          </button>
        </Tooltip>
      </div>
    </header>
  )
}
