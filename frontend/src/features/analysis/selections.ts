import { CBM_CONFIG, type CbmSensorKey } from '../../config/cbm'
import { bucketKeyTitle, type AlertRow, type AnalysisResult } from './analytics'
import { HOURS } from './chartConfigs'

/**
 * What a chart click shows: the incidents behind the clicked mark. Each
 * builder uses the same predicate as the aggregation in analytics.ts, so the
 * card's count always equals the clicked value.
 */
export interface Selection {
  key: string
  title: string
  /** Scope line under the title ("Velocity · Boiler"). */
  context?: string
  rows: AlertRow[]
}

const alerts = (result: AnalysisResult) => result.rows.filter((r) => r.kind === 'alert')

export function bucketSelection(result: AnalysisResult, index: number): Selection | null {
  const bucket = result.series.buckets[index]
  if (!bucket) return null
  const hourly = result.series.granularity === 'hour'
  return {
    key: `bucket:${bucket.key}`,
    title: bucketKeyTitle(bucket.key),
    context: hourly ? 'Incidents in this hour' : 'Incidents on this day',
    rows: alerts(result).filter((r) => (hourly ? r.hourKey : r.dateKey) === bucket.key),
  }
}

export function deviceSelection(result: AnalysisResult, devID: string): Selection | null {
  const rows = alerts(result).filter((r) => r.devID === devID)
  if (rows.length === 0) return null
  const device = rows[0].device
  return {
    key: `device:${devID}`,
    title: device.devName,
    context: [device.areas.join(', '), device.assetType].filter(Boolean).join(' · '),
    rows,
  }
}

export function heatSelection(result: AnalysisResult, area: string, sensor: CbmSensorKey): Selection {
  return {
    key: `heat:${area}|${sensor}`,
    title: `${area} · ${CBM_CONFIG.sensors[sensor].label}`,
    context: 'Area × sensor',
    rows: alerts(result).filter((r) => r.device.area === area && r.sensor === sensor),
  }
}

export function hourSelection(result: AnalysisResult, hour: number): Selection {
  return {
    key: `hour:${hour}`,
    title: `${HOURS[hour]}–${HOURS[(hour + 1) % 24]}`,
    context: 'Every day in the window, local time',
    rows: alerts(result).filter((r) => r.hour === hour),
  }
}

export function sensorSelection(result: AnalysisResult, sensor: CbmSensorKey): Selection {
  return {
    key: `sensor:${sensor}`,
    title: CBM_CONFIG.sensors[sensor].label,
    context: 'All devices',
    rows: alerts(result).filter((r) => r.sensor === sensor),
  }
}

export function assetTypeSelection(result: AnalysisResult, type: string): Selection {
  return {
    key: `asset:${type}`,
    title: `${type} assets`,
    context: 'By asset type',
    rows: alerts(result).filter((r) => r.device.assetType === type),
  }
}
