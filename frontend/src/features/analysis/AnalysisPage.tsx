import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import {
  Bell,
  BellRing,
  Calendar,
  ChartColumn,
  ChartPie,
  Clock,
  Cpu,
  Grid3x3,
  MailWarning,
  OctagonAlert,
  RefreshCw,
  ShieldCheck,
  TrendingUp,
  TriangleAlert,
} from 'lucide-react'
import type { Chart, Point } from 'highcharts'
import { Button } from '@faclon-labs/design-sdk/Button'
import { DatePicker } from '@faclon-labs/design-sdk/DatePicker'
import { SelectInput } from '@faclon-labs/design-sdk/SelectInput'
import { ActionListItem } from '@faclon-labs/design-sdk/ActionListItem'
import { exportChart } from '@faclon-labs/design-sdk/Chart'
import { EmptyState, NoNotificationIllustration, TechnicalHiccupIllustration } from '@faclon-labs/design-sdk/EmptyState'
import { useToast } from '@faclon-labs/design-sdk/Toast'
import { KpiStrip, type KpiItem } from '../../components/KpiStrip'
import { useDeviceInventory } from '../../hooks/useDeviceInventory'
import { UNKNOWN_BUCKET } from '../../hooks/useInventoryFilters'
import { resolveEventCategoryIds } from '../../services/eventCategories'
import {
  buildEventTagIndex,
  classifyEvent,
  invalidateEventLog,
  isAckConfigured,
  loadEventLog,
  markEventsRead,
  type ClassifiedEvent,
} from '../../services/eventLog'
import { exportAlerts } from '../../services/excel'
import { getClusterMonitoredSnapshot, getLatestConfigSnapshot } from '../../services/triggerSync'
import { currentTimezone } from '../../services/triggers'
import { CBM_CONFIG, type CbmSensorKey } from '../../config/cbm'
import {
  computeAnalysis,
  countActiveFilters,
  EMPTY_ANALYSIS_FILTERS,
  type AlertRow,
  type AnalysisFilters,
  type AnalysisWindow,
  type Metric,
} from './analytics'
import { readAnalysisSession, writeAnalysisSession, type AnalysisDateRange, type AnalysisPreset } from './analysisSession'
import { AnalysisFiltersBar } from './AnalysisFilters'
import { getUiSettingsSnapshot, subscribeUiSettings } from '../../services/uiSettings'
import { filterChips } from './filterChips'
import { ChartCard, type ChartExportFormat } from './AnalysisCard'
import { HcChart, type PointAnchor } from './HcChart'
import { PointDetailCard } from './PointDetailCard'
import { NeedsAttention } from './NeedsAttention'
import { AssetHealth } from './AssetHealth'
import { AlertsTable } from './AlertsTable'
import { AlertDrawer, type AlertHistory } from './AlertDrawer'
import { computePriorities } from './priority'
import {
  assetTypeSelection,
  bucketSelection,
  deviceSelection,
  heatSelection,
  hourSelection,
  sensorSelection,
  type Selection,
} from './selections'
import {
  assetTypeOptions,
  heatHeight,
  heatOptions,
  hourOptions,
  offendersHeight,
  offendersOptions,
  overTimeOptions,
  sensorOptions,
  type HeatPointMeta,
} from './chartConfigs'
import { useChartTheme } from './useChartTheme'
import { deltaDisplay, formatCount, formatDateTime, formatDurationMs, formatTime, windowLabel } from './format'
import '../inventory/inventory.css'
import './analysis.css'

const PRESET_MS: Record<Exclude<AnalysisPreset, 'custom'>, number> = {
  '24h': 24 * 3_600_000,
  '7d': 7 * 86_400_000,
  '30d': 30 * 86_400_000,
}

const PRESET_OPTIONS: { value: AnalysisPreset; label: string }[] = [
  { value: '24h', label: 'Last 24 hours' },
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
  { value: 'custom', label: 'Custom range' },
]

type LoadStatus = 'idle' | 'loading' | 'ready' | 'error'

const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
const formatDay = (ms: number) => new Date(ms).toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' })

interface AnalysisPageProps {
  onOpenDevice: (devID: string, sensor: CbmSensorKey) => void
}

interface PinnedDetail {
  selection: Selection
  anchor: PointAnchor
}

/**
 * Alert Analysis: every incident the engine raised in the selected window
 * (a base alert plus its escalations), aggregated into KPIs, a ranked
 * "needs attention" list, charts and the alert log. Data = the ENMS event
 * log (one fetch covering the window AND the previous window of the same
 * length, for the comparisons), classified through the ENMS categories the
 * trigger builder tags its triggers with. The filter card is the only
 * filter; clicking a chart mark pins a card with the incidents behind it.
 */
export function AnalysisPage({ onOpenDevice }: AnalysisPageProps) {
  const {
    rows: devices,
    areaOptions: assetAreaOptions,
    status: inventoryStatus,
    error: inventoryError,
    refresh: refreshInventory,
  } = useDeviceInventory()
  const toast = useToast()
  const timezone = useMemo(() => currentTimezone(), [])
  const { tones, base } = useChartTheme()

  // Window + filters survive a jump into Trigger Management and back.
  const [initial] = useState(() => readAnalysisSession())
  const [preset, setPreset] = useState<AnalysisPreset>(initial.preset)
  const [custom, setCustom] = useState<AnalysisDateRange | null>(initial.custom)
  // "Now" is fixed per load so the window does not drift between renders;
  // Refresh re-anchors it.
  const [now, setNow] = useState(initial.now)
  const [filters, setFilters] = useState<AnalysisFilters>(initial.filters)
  const uiSettings = useSyncExternalStore(subscribeUiSettings, getUiSettingsSnapshot)
  const [openAlert, setOpenAlert] = useState<AlertRow | null>(null)
  const [pinned, setPinned] = useState<PinnedDetail | null>(null)
  useEffect(() => {
    writeAnalysisSession({ preset, custom, filters, now })
  }, [preset, custom, filters, now])

  const window = useMemo<AnalysisWindow>(() => {
    if (preset === 'custom' && custom) {
      const start = startOfDay(custom.start)
      const end = Math.min(startOfDay(custom.end) + 86_400_000, now)
      return end > start ? { start, end } : { start: end - 86_400_000, end }
    }
    const span = PRESET_MS[preset === 'custom' ? '7d' : preset]
    return { start: now - span, end: now }
  }, [preset, custom, now])

  const [status, setStatus] = useState<LoadStatus>('idle')
  const [error, setError] = useState<string | null>(null)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [events, setEvents] = useState<ClassifiedEvent[]>([])
  const [loadedAt, setLoadedAt] = useState<number | null>(null)
  const [loadSeq, setLoadSeq] = useState(0)

  useEffect(() => {
    let cancelled = false
    setStatus('loading')
    setError(null)
    setProgress(null)
    setPinned(null)
    const span = window.end - window.start
    const range = { start: new Date(window.start - span), end: new Date(window.end) }
    ;(async () => {
      try {
        const categories = await resolveEventCategoryIds()
        const index = buildEventTagIndex(categories)
        const entries = await loadEventLog(range, timezone, (done, total) => {
          if (!cancelled) setProgress({ done, total })
        })
        if (cancelled) return
        const classified: ClassifiedEvent[] = []
        for (const entry of entries) {
          const event = classifyEvent(entry, index, timezone)
          if (event) classified.push(event)
        }
        setEvents(classified)
        setLoadedAt(Date.now())
        setStatus('ready')
      } catch (cause) {
        if (cancelled) return
        setError(cause instanceof Error ? cause.message : String(cause))
        setStatus('error')
      }
    })()
    return () => {
      cancelled = true
    }
  }, [window.start, window.end, timezone, loadSeq])

  const refresh = useCallback(() => {
    invalidateEventLog()
    setNow(Date.now())
    setLoadSeq((n) => n + 1)
    if (inventoryStatus === 'error') refreshInventory()
  }, [inventoryStatus, refreshInventory])

  // Policies come from the trigger page's live config (always mounted).
  const config = useMemo(() => getLatestConfigSnapshot(), [events, loadSeq]) // eslint-disable-line react-hooks/exhaustive-deps

  const result = useMemo(
    () => computeAnalysis(events, devices, config, window, filters, timezone, getClusterMonitoredSnapshot(devices)),
    [events, devices, config, window, filters, timezone],
  )
  const deviceByID = useMemo(() => new Map(devices.map((row) => [row.devID, row])), [devices])
  const attention = useMemo(
    () =>
      computePriorities({
        rows: result.rows,
        priorRows: result.priorRows,
        window,
        now: window.end,
        devices: deviceByID,
        config,
      }),
    [result.rows, result.priorRows, window, deviceByID, config],
  )

  // A filter change re-scopes every chart, so a pinned card would be stale.
  useEffect(() => {
    setPinned(null)
  }, [filters])

  const areaOptions = useMemo(() => {
    const options = [...assetAreaOptions]
    if (devices.some((d) => d.areas.length === 0)) options.push(UNKNOWN_BUCKET)
    return options
  }, [assetAreaOptions, devices])
  const assetTypeOptionsList = useMemo(() => {
    const options: string[] = CBM_CONFIG.assetTypeRules.map((r) => r.type)
    if (devices.some((d) => d.assetType === null)) options.push(UNKNOWN_BUCKET)
    return options
  }, [devices])

  // ── Click → pinned detail card ────────────────────────────────────────
  const pin = useCallback((selection: Selection | null, anchor: PointAnchor) => {
    if (selection && selection.rows.length > 0) setPinned({ selection, anchor })
  }, [])
  const closePinned = useCallback(() => setPinned(null), [])
  const assetTypes = useMemo(() => Object.keys(result.byAssetType).sort(), [result.byAssetType])

  const onBucketClick = useCallback((point: Point, anchor: PointAnchor) => pin(bucketSelection(result, point.index), anchor), [pin, result])
  const onOffenderClick = useCallback(
    (point: Point, anchor: PointAnchor) => {
      const row = result.topOffenders[point.index]
      if (row) pin(deviceSelection(result, row.devID), anchor)
    },
    [pin, result],
  )
  const onHeatClick = useCallback(
    (point: Point, anchor: PointAnchor) => {
      const meta = (point.options as { custom?: HeatPointMeta }).custom
      if (meta && meta.available && meta.warning + meta.critical > 0) pin(heatSelection(result, meta.area, meta.sensor), anchor)
    },
    [pin, result],
  )
  const onHourClick = useCallback((point: Point, anchor: PointAnchor) => pin(hourSelection(result, point.index), anchor), [pin, result])
  const onSensorClick = useCallback(
    (point: Point, anchor: PointAnchor) => {
      const sensor = (point.options as { custom?: { sensor: CbmSensorKey } }).custom?.sensor
      if (sensor) pin(sensorSelection(result, sensor), anchor)
    },
    [pin, result],
  )
  const onAssetTypeClick = useCallback(
    (point: Point, anchor: PointAnchor) => {
      const type = assetTypes[point.index]
      if (type) pin(assetTypeSelection(result, type), anchor)
    },
    [pin, result, assetTypes],
  )
  const viewDeviceAlerts = useCallback((devID: string, anchor: PointAnchor) => pin(deviceSelection(result, devID), anchor), [pin, result])
  const showDeviceFromDrawer = useCallback(
    (devID: string) => {
      const w = globalThis.innerWidth
      const h = globalThis.innerHeight
      pin(deviceSelection(result, devID), { left: w - 24, right: w - 24, top: h / 2, bottom: h / 2, width: 0, height: 0 })
    },
    [pin, result],
  )
  const openAlertFromCard = useCallback((row: AlertRow) => {
    setPinned(null)
    setOpenAlert(row)
  }, [])

  // ── Chart options (memoised: Highcharts updates on identity changes) ──
  const overTime = useMemo(() => overTimeOptions(result, tones), [result, tones])
  const offenders = useMemo(() => offendersOptions(result.topOffenders, tones), [result.topOffenders, tones])
  const heat = useMemo(() => heatOptions(result.heat, tones), [result.heat, tones])
  const hours = useMemo(() => hourOptions(result.hourOfDay, tones), [result.hourOfDay, tones])
  const sensors = useMemo(() => sensorOptions(result.bySensor, result.total.value, tones), [result.bySensor, result.total.value, tones])
  const assets = useMemo(() => assetTypeOptions(assetTypes, result.byAssetType, tones), [assetTypes, result.byAssetType, tones])

  // Chart instances for the download menu in each card head.
  const charts = useRef<Record<string, Chart>>({})
  const ready = useCallback(
    (key: string) => (instance: Chart) => {
      charts.current[key] = instance
    },
    [],
  )
  const exporter = (key: string, fileName: string) => (format: ChartExportFormat) =>
    exportChart({ instance: charts.current[key], engine: 'highcharts', format, fileName })

  // ── KPI strip (Trigger Management tiles) ─────────────────────────────
  const periodLabel = `previous ${windowLabel(window.end - window.start)}`
  const deltaNote = (metric: Metric): Pick<KpiItem, 'note' | 'noteTone'> => {
    const d = deltaDisplay(metric, periodLabel)
    return { note: `${d.arrow === '—' ? '' : `${d.arrow} `}${d.text}`, noteTone: d.tone }
  }
  const coveragePct = result.coverage.total > 0 ? Math.round((result.coverage.monitored / result.coverage.total) * 100) : 0
  const kpis: KpiItem[] = [
    { key: 'total', label: 'Incidents', value: formatCount(result.total.value), tone: 'blue', icon: Bell, ...deltaNote(result.total) },
    { key: 'critical', label: 'Critical', value: formatCount(result.critical.value), tone: 'red', icon: OctagonAlert, ...deltaNote(result.critical) },
    { key: 'warning', label: 'Warning', value: formatCount(result.warning.value), tone: 'amber', icon: TriangleAlert, ...deltaNote(result.warning) },
    { key: 'escalated', label: 'Escalated', value: formatCount(result.escalated.value), tone: 'violet', icon: TrendingUp, ...deltaNote(result.escalated) },
    {
      key: 'unread',
      label: 'Unacknowledged',
      value: formatCount(result.unread),
      tone: 'gray',
      icon: MailWarning,
      note: result.total.value > 0 ? `of ${formatCount(result.total.value)} incidents` : 'nothing pending',
    },
    {
      key: 'coverage',
      label: 'Monitoring coverage',
      value: `${coveragePct}%`,
      tone: 'green',
      icon: ShieldCheck,
      note: `${result.coverage.monitored} of ${result.coverage.total} devices monitored`,
    },
  ]
  const comparisonNote = `Incidents = a base alert plus its escalations. Changes compare with the ${periodLabel} (${formatDateTime(
    window.start - (window.end - window.start),
  )} – ${formatDateTime(window.start)}).`

  // ── Table / drawer ────────────────────────────────────────────────────
  const chips = filterChips(filters, setFilters)
  const filterSummary = chips.length > 0 ? chips.map((c) => c.label).join(', ') : null

  const exportRows = () => {
    exportAlerts(
      result.rows.map((row) => ({
        time: formatDateTime(row.at),
        device: row.device.devName,
        devID: row.devID,
        area: row.device.area,
        assetType: row.device.assetType,
        sensor: row.sensor ? CBM_CONFIG.sensors[row.sensor].label : '',
        severity: row.severity ? CBM_CONFIG.severity[row.severity].label : 'Other',
        level: row.level > 0 ? `Esc ${row.level}` : 'Base',
        duration: formatDurationMs(row.durationMs),
        read: row.isRead ? 'Yes' : 'No',
        message: row.message,
      })),
      `cbm-alerts-${windowLabel(window.end - window.start).replace(/\s+/g, '-')}.xlsx`,
    ).catch((cause) => {
      toast.show({ color: 'Negative', content: `Export failed: ${String(cause)}` })
    })
  }

  const acknowledge = async (ids: string[]) => {
    try {
      await markEventsRead(ids)
      toast.show({ color: 'Positive', content: `${ids.length} alert${ids.length === 1 ? '' : 's'} acknowledged.` })
      setLoadSeq((n) => n + 1)
    } catch (cause) {
      toast.show({ color: 'Negative', content: `Acknowledge failed: ${String(cause)}` })
      throw cause
    }
  }

  const history = useMemo<AlertHistory | null>(() => {
    if (!openAlert || !openAlert.sensor) return null
    const same = events.filter(
      (e) => e.devID === openAlert.devID && e.sensor === openAlert.sensor && e.at >= window.start && e.at < window.end,
    )
    const times = same.map((e) => e.at)
    return { count: same.length, first: times.length ? Math.min(...times) : null, last: times.length ? Math.max(...times) : null }
  }, [openAlert, events, window])

  // ── States ────────────────────────────────────────────────────────────
  const anyLoading = status === 'loading' || inventoryStatus === 'loading'
  const initialLoading = (status === 'loading' || status === 'idle') && events.length === 0
  const refreshing = status === 'loading' && events.length > 0
  const failure =
    status === 'error'
      ? `The event log could not be loaded: ${error ?? 'unknown error'}`
      : inventoryStatus === 'error'
        ? `The device inventory could not be loaded: ${inventoryError ?? 'unknown error'}`
        : null
  const empty = status === 'ready' && result.rows.length === 0
  const activeFilters = countActiveFilters(filters)
  const presetLabel = PRESET_OPTIONS.find((o) => o.value === preset)?.label ?? 'Last 7 days'
  const severityLegend = [
    { label: 'Critical', color: tones.critical },
    { label: 'Warning', color: tones.warning },
  ]
  const topShare =
    result.total.value > 0
      ? Math.round((result.topOffenders.slice(0, 10).reduce((n, r) => n + r.total, 0) / result.total.value) * 100)
      : 0

  return (
    <div className="policy-page analysis-page" data-testid="analysis-page">
      {anyLoading && (
        <div className="page-loader" data-testid="page-loader" aria-hidden="true">
          <div className="page-loader-bar" />
        </div>
      )}

      <header className="page-header analysis-header">
        <div className="page-header-identity">
          <h1 className="page-title">CBM Alert Analysis</h1>
          <p className="page-subtitle">
            Review fired alerts, find the devices that need maintenance first, and follow up on escalations for condition
            monitoring devices.
          </p>
          <p className="analysis-range" data-testid="analysis-range">
            <Calendar size={13} aria-hidden="true" />
            <span className="analysis-range-window">
              {formatDay(window.start)} – {formatDay(window.end)}
            </span>
            {loadedAt != null ? ` · Last updated ${formatTime(loadedAt)}` : ''}
            {progress && status === 'loading' && progress.total > 1 ? ` · loading page ${progress.done}/${progress.total}` : ''}
            {refreshing ? ' · refreshing' : ''}
            {status === 'ready' && result.other > 0 ? ` · ${result.other} other platform event${result.other === 1 ? '' : 's'} in range` : ''}
            {status === 'ready' && result.unknownDevices > 0
              ? ` · ${result.unknownDevices} unknown device${result.unknownDevices === 1 ? '' : 's'}`
              : ''}
          </p>
        </div>
        <div className="page-header-actions">
          <div className="an-range-select" data-testid="analysis-range-select">
            <SelectInput label="Time range" leadingIcon={<Calendar size={15} />} value={presetLabel}>
              {PRESET_OPTIONS.map((option) => (
                <ActionListItem
                  key={option.value}
                  selectionType="Single"
                  title={option.label}
                  isSelected={preset === option.value}
                  onClick={() => setPreset(option.value)}
                />
              ))}
            </SelectInput>
          </div>
          {preset === 'custom' && (
            <div className="analysis-datepicker" data-testid="analysis-datepicker">
              <DatePicker
                mode="range"
                placeholder="Select range"
                showPresets={false}
                rangeValue={custom}
                onRangeChange={(range: AnalysisDateRange | null) => setCustom(range)}
              />
            </div>
          )}
          <Button
            size="Small"
            label="Refresh"
            leadingIcon={<RefreshCw size={14} />}
            onClick={refresh}
            isLoading={anyLoading}
            isDisabled={anyLoading}
            data-testid="analysis-refresh"
          />
        </div>
      </header>

      {failure ? (
        <div className="an-card analysis-state" data-testid="analysis-error">
          <EmptyState
            illustration={<TechnicalHiccupIllustration size={90} />}
            title="This page could not be loaded"
            description={failure}
            primaryAction={<Button variant="Secondary" label="Retry" onClick={refresh} />}
          />
        </div>
      ) : (
        <>
          <div className="analysis-kpis" data-testid="analysis-kpis" aria-busy={initialLoading}>
            <KpiStrip items={initialLoading ? kpis.map((k) => ({ ...k, value: '–', note: 'loading…', noteTone: undefined })) : kpis} />
            <p className="analysis-footnote" data-testid="metric-footnote">
              {comparisonNote}
            </p>
          </div>

          <AnalysisFiltersBar
            filters={filters}
            setFilters={setFilters}
            areaOptions={areaOptions}
            assetTypeOptions={uiSettings.assetTypeEnabled ? assetTypeOptionsList : []}
            matched={result.total.value}
            windowTotal={result.windowTotal}
          />

          {empty ? (
            <div className="an-card analysis-state" data-testid="analysis-empty">
              <EmptyState
                illustration={<NoNotificationIllustration size={90} />}
                title={activeFilters > 0 ? 'No incidents match these filters' : 'No alerts in this window'}
                description={
                  activeFilters > 0
                    ? 'Every incident in the window is excluded by the current filters.'
                    : 'Nothing was fired for the selected range. Widen the window to see earlier alerts.'
                }
                primaryAction={
                  activeFilters > 0 ? (
                    <Button variant="Secondary" label="Clear filters" onClick={() => setFilters(EMPTY_ANALYSIS_FILTERS)} />
                  ) : undefined
                }
              />
            </div>
          ) : (
            <div className="analysis-grid">
              <NeedsAttention rows={attention} loading={initialLoading} onViewAlerts={viewDeviceAlerts} onOpenDevice={onOpenDevice} />

              <ChartCard
                icon={BellRing}
                tone="blue"
                title="Alerts over time"
                note={
                  <>
                    <Clock size={12} aria-hidden="true" /> Incidents {result.series.granularity === 'hour' ? 'per hour' : 'per day'} by
                    severity · click a bar for details
                  </>
                }
                legend={severityLegend}
                height={250}
                className="span-8"
                testId="chart-over-time"
                loading={initialLoading}
                onExport={exporter('overTime', 'alerts-over-time')}
              >
                <HcChart
                  base={base}
                  options={overTime}
                  height={250}
                  onPointClick={onBucketClick}
                  onReady={ready('overTime')}
                  ariaLabel="Incidents over time by severity"
                />
              </ChartCard>

              <ChartCard
                icon={Cpu}
                tone="critical"
                title="Top devices"
                note={
                  result.topOffenders.length > 0
                    ? `Top ${Math.min(10, result.topOffenders.length)} = ${topShare}% of incidents · click a bar for details`
                    : 'No device alerted'
                }
                legend={severityLegend}
                height={offendersHeight(result.topOffenders)}
                className="span-4"
                testId="chart-offenders"
                loading={initialLoading}
                onExport={exporter('offenders', 'top-devices')}
              >
                <HcChart
                  base={base}
                  options={offenders}
                  height={offendersHeight(result.topOffenders)}
                  onPointClick={onOffenderClick}
                  onReady={ready('offenders')}
                  ariaLabel="Devices with the most incidents"
                />
              </ChartCard>

              <ChartCard
                icon={Grid3x3}
                tone="violet"
                title="Area × sensor"
                note="Incidents per area and sensor · red outline = includes critical · — = sensor not fitted"
                height={heatHeight(result.heat)}
                className="span-6"
                testId="chart-heat"
                loading={initialLoading}
                onExport={exporter('heat', 'area-by-sensor')}
              >
                <HcChart
                  base={base}
                  options={heat}
                  height={heatHeight(result.heat)}
                  onPointClick={onHeatClick}
                  onReady={ready('heat')}
                  ariaLabel="Incidents per area and sensor"
                />
              </ChartCard>

              <ChartCard
                icon={Clock}
                tone="warning"
                title="Hour of day"
                note="When incidents fire, local time · darkest bar = busiest hour"
                height={heatHeight(result.heat)}
                className="span-6"
                testId="chart-hour"
                loading={initialLoading}
                onExport={exporter('hour', 'alerts-by-hour')}
              >
                <HcChart
                  base={base}
                  options={hours}
                  height={Math.max(220, Math.min(heatHeight(result.heat), 360))}
                  onPointClick={onHourClick}
                  onReady={ready('hour')}
                  ariaLabel="Incidents by hour of day"
                />
              </ChartCard>

              <ChartCard
                icon={ChartPie}
                tone="blue"
                title="Alerts by sensor"
                note="Share of incidents · click a slice for details"
                height={200}
                className="span-6"
                testId="chart-sensor"
                loading={initialLoading}
                onExport={exporter('sensor', 'alerts-by-sensor')}
                aside={
                  <ul className="share-list" data-testid="sensor-share-list">
                    {CBM_CONFIG.sensorOrder.map((sensor) => {
                      const value = result.bySensor[sensor]
                      const pct = result.total.value > 0 ? Math.round((value / result.total.value) * 1000) / 10 : 0
                      return (
                        <li key={sensor} className="share-row">
                          <button
                            type="button"
                            className="share-button"
                            disabled={value === 0}
                            onClick={(event) => {
                              const r = event.currentTarget.getBoundingClientRect()
                              pin(sensorSelection(result, sensor), { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height })
                            }}
                          >
                            <span className="share-swatch" style={{ background: tones.sensors[sensor] }} aria-hidden="true" />
                            <span className="share-name">{CBM_CONFIG.sensors[sensor].label}</span>
                            <span className="share-bar" aria-hidden="true">
                              <span style={{ width: `${pct}%`, background: tones.sensors[sensor] }} />
                            </span>
                            <span className="share-pct">{pct}%</span>
                            <span className="share-value">{formatCount(value)}</span>
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                }
              >
                <HcChart
                  base={base}
                  options={sensors}
                  height={200}
                  onPointClick={onSensorClick}
                  onReady={ready('sensor')}
                  ariaLabel="Share of incidents per sensor"
                />
              </ChartCard>

              {uiSettings.assetTypeEnabled && (
              <ChartCard
                icon={ChartColumn}
                tone="green"
                title="By asset type"
                note="Electrical vs mechanical · click a bar for details"
                height={200}
                className="span-6"
                testId="chart-asset-type"
                loading={initialLoading}
                onExport={exporter('asset', 'alerts-by-asset-type')}
              >
                <HcChart
                  base={base}
                  options={assets}
                  height={200}
                  onPointClick={onAssetTypeClick}
                  onReady={ready('asset')}
                  ariaLabel="Incidents per asset type"
                />
              </ChartCard>
              )}

              {/* Healthy / unmonitored are inventory facts and stay visible for a quiet window too. */}
              <AssetHealth result={result} onOpenDevice={onOpenDevice} onViewAlerts={viewDeviceAlerts} />

              <AlertsTable
                rows={result.rows}
                loading={initialLoading}
                filterSummary={filterSummary}
                ackConfigured={isAckConfigured()}
                onAcknowledge={acknowledge}
                onExport={exportRows}
                onOpenDevice={onOpenDevice}
                onOpenAlert={setOpenAlert}
              />
            </div>
          )}

          {empty && (
            <div className="analysis-grid">
              <AssetHealth result={result} onOpenDevice={onOpenDevice} onViewAlerts={viewDeviceAlerts} />
            </div>
          )}
        </>
      )}

      <PointDetailCard
        selection={pinned?.selection ?? null}
        anchor={pinned?.anchor ?? null}
        onClose={closePinned}
        onOpenAlert={openAlertFromCard}
        onOpenDevice={onOpenDevice}
      />

      <AlertDrawer
        row={openAlert}
        device={openAlert ? (deviceByID.get(openAlert.devID) ?? null) : null}
        config={config}
        history={history}
        ackConfigured={isAckConfigured()}
        onAcknowledge={acknowledge}
        onOpenDevice={onOpenDevice}
        onShowDevice={showDeviceFromDrawer}
        onClose={() => setOpenAlert(null)}
      />
    </div>
  )
}
