import type { Options, Point, SeriesOptionsType } from 'highcharts'
import { CBM_CONFIG, type CbmSensorKey } from '../../config/cbm'
import { bucketKeyTitle, type AnalysisResult, type OffenderRow } from './analytics'
import { alpha, tipHtml, type ChartTones } from './useChartTheme'

/**
 * One option builder per chart card. Pure: data + tones in, Highcharts
 * options out. Severity is always red (critical) and amber (warning);
 * sensors use their own hues; everything else is the accent.
 */

export const HOURS = Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, '0')}:00`)
export const OFFENDER_LIMIT = 10

type TipContext = { points?: { point?: Point; index?: number }[]; point?: Point; index?: number }

/** Category index of a hovered point, for shared and single tooltips alike. */
function tipIndex(ctx: TipContext): number {
  const first = ctx.points?.[0]
  return first?.point?.index ?? first?.index ?? ctx.point?.index ?? ctx.index ?? 0
}

const dataLabelStyle = (t: ChartTones) => ({ fontSize: '11px', fontWeight: '600', color: t.secondary, textOutline: 'none' })

/** Incidents per day (or hour) stacked by severity; critical sits on the axis. */
export function overTimeOptions(result: AnalysisResult, t: ChartTones): Options {
  const { buckets, warning, critical, granularity } = result.series
  return {
    chart: { type: 'column' },
    xAxis: {
      categories: buckets.map((b) => b.label),
      labels: { autoRotation: undefined },
      tickInterval: buckets.length > 16 ? Math.ceil(buckets.length / 12) : undefined,
    },
    yAxis: { title: { text: granularity === 'hour' ? 'Incidents per hour' : 'Incidents per day' } },
    plotOptions: { column: { stacking: 'normal', pointPadding: 0.08, groupPadding: 0.12, maxPointWidth: 44 } },
    tooltip: {
      shared: true,
      formatter: function (this: unknown) {
        const i = tipIndex(this as TipContext)
        const crit = critical[i] ?? 0
        const warn = warning[i] ?? 0
        return tipHtml(buckets[i] ? bucketKeyTitle(buckets[i].key) : '', [
          { label: 'Critical', value: crit, color: t.critical },
          { label: 'Warning', value: warn, color: t.warning },
          { label: 'Total incidents', value: crit + warn, bold: true },
        ])
      },
    },
    // Warning first so critical stacks at the base and its trend reads from zero.
    series: [
      { type: 'column', name: 'Warning', data: warning, color: t.warning },
      { type: 'column', name: 'Critical', data: critical, color: t.critical },
    ],
  }
}

/** Devices with the most incidents, stacked by severity, total at the bar end. */
export function offendersOptions(rows: OffenderRow[], t: ChartTones): Options {
  const top = rows.slice(0, OFFENDER_LIMIT)
  return {
    chart: { type: 'bar', marginLeft: 150 },
    xAxis: {
      categories: top.map((r) => r.devName),
      lineWidth: 0,
      labels: { style: { fontSize: '11px', color: t.secondary, width: 140, textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
    },
    yAxis: {
      title: { text: undefined },
      stackLabels: { enabled: true, style: dataLabelStyle(t) },
    },
    plotOptions: { bar: { stacking: 'normal', pointPadding: 0.1, groupPadding: 0.08, maxPointWidth: 18 } },
    tooltip: {
      shared: true,
      formatter: function (this: unknown) {
        const row = top[tipIndex(this as TipContext)]
        if (!row) return ''
        return tipHtml(`${row.devName} · ${row.area}`, [
          { label: 'Critical', value: row.critical, color: t.critical },
          { label: 'Warning', value: row.warning, color: t.warning },
          { label: 'Escalated', value: row.escalated },
          { label: 'Total incidents', value: row.total, bold: true },
        ])
      },
    },
    series: [
      { type: 'bar', name: 'Warning', data: top.map((r) => r.warning), color: t.warning },
      { type: 'bar', name: 'Critical', data: top.map((r) => r.critical), color: t.critical },
    ],
  }
}

export function offendersHeight(rows: OffenderRow[]): number {
  return Math.max(160, Math.min(rows.length, OFFENDER_LIMIT) * 30 + 36)
}

export interface HeatPointMeta {
  area: string
  sensor: CbmSensorKey
  warning: number
  critical: number
  available: boolean
}

/**
 * Area × sensor grid. Cells shade by incident count; cells that include a
 * critical incident get a red outline; sensors no device in the area
 * carries are grey with a dash and cannot be clicked.
 */
export function heatOptions(heat: AnalysisResult['heat'], t: ChartTones): Options {
  const data: { x: number; y: number; value: number | null; borderColor?: string; custom: HeatPointMeta }[] = []
  heat.areas.forEach((area, y) => {
    heat.sensors.forEach((sensor, x) => {
      const cell = heat.cells[area]?.[sensor]
      const available = Boolean(heat.availability[area]?.[sensor]) || cell != null
      const warning = cell?.warning ?? 0
      const critical = cell?.critical ?? 0
      data.push({
        x,
        y,
        value: available ? warning + critical : null,
        borderColor: critical > 0 ? t.critical : t.surface,
        custom: { area, sensor, warning, critical, available },
      })
    })
  })
  return {
    chart: { type: 'heatmap', marginTop: 28 },
    xAxis: {
      categories: heat.sensors.map((s) => CBM_CONFIG.sensors[s].label),
      opposite: true,
      lineWidth: 0,
      labels: { style: { fontSize: '11px', fontWeight: '600', color: t.secondary } },
    },
    yAxis: {
      categories: heat.areas,
      reversed: true,
      title: { text: undefined },
      gridLineWidth: 0,
      labels: { style: { fontSize: '11px', color: t.secondary, width: 120, textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
    },
    colorAxis: {
      min: 0,
      minColor: alpha(t.accent, 0.04),
      maxColor: alpha(t.accent, 0.5),
    },
    tooltip: {
      formatter: function (this: unknown) {
        const meta = (this as { point: { custom: HeatPointMeta } }).point.custom
        const header = `${meta.area} · ${CBM_CONFIG.sensors[meta.sensor].label}`
        if (!meta.available) return tipHtml(header, [], 'No device in this area carries this sensor')
        return tipHtml(
          header,
          [
            { label: 'Critical', value: meta.critical, color: t.critical },
            { label: 'Warning', value: meta.warning, color: t.warning },
            { label: 'Total incidents', value: meta.critical + meta.warning, bold: true },
          ],
          meta.critical + meta.warning > 0 ? 'Click for details' : '',
        )
      },
    },
    series: [
      {
        type: 'heatmap',
        name: 'Incidents',
        data,
        borderWidth: 2,
        nullColor: t.neutralFill,
        dataLabels: {
          enabled: true,
          style: { fontSize: '12px', fontWeight: '600', color: t.text, textOutline: 'none' },
          formatter: function (this: unknown) {
            const value = (this as { point: { value: number | null } }).point.value
            return value == null ? '—' : String(value)
          },
        },
      } as SeriesOptionsType,
    ],
  }
}

export function heatHeight(heat: AnalysisResult['heat']): number {
  return Math.max(150, heat.areas.length * 36 + 48)
}

/** Incidents by local hour; the busiest hours carry the full accent. */
export function hourOptions(hourOfDay: number[], t: ChartTones): Options {
  const max = Math.max(0, ...hourOfDay)
  return {
    chart: { type: 'column' },
    xAxis: { categories: HOURS.map((h) => h.slice(0, 2)), tickInterval: 3, labels: { autoRotation: undefined } },
    yAxis: { title: { text: 'Incidents' } },
    plotOptions: { column: { pointPadding: 0.06, groupPadding: 0.06, borderRadius: 3 } },
    tooltip: {
      formatter: function (this: unknown) {
        const i = tipIndex(this as TipContext)
        return tipHtml(`${HOURS[i]}–${HOURS[(i + 1) % 24]}${max > 0 && hourOfDay[i] === max ? ' · busiest hour' : ''}`, [
          { label: 'Incidents', value: hourOfDay[i] ?? 0, color: t.accent },
        ])
      },
    },
    series: [
      {
        type: 'column',
        name: 'Incidents',
        data: hourOfDay.map((y) => ({ y, color: max > 0 && y === max ? t.accent : alpha(t.accent, 0.42) })),
      },
    ],
  }
}

/** Share of incidents per sensor (donut, total in the middle). */
export function sensorOptions(bySensor: Record<CbmSensorKey, number>, total: number, t: ChartTones): Options {
  const keys = CBM_CONFIG.sensorOrder.filter((s) => bySensor[s] > 0)
  return {
    chart: { type: 'pie' },
    title: {
      text: total.toLocaleString('en-US'),
      verticalAlign: 'middle',
      y: 4,
      style: { fontSize: '20px', fontWeight: '700', color: t.text },
    },
    subtitle: { text: 'incidents', verticalAlign: 'middle', y: 20, style: { fontSize: '11px', color: t.tertiary } },
    plotOptions: {
      pie: {
        innerSize: '68%',
        borderWidth: 2,
        borderColor: t.surface,
        dataLabels: { enabled: false },
        size: '100%',
      },
    },
    tooltip: {
      formatter: function (this: unknown) {
        const point = (this as { point: Point & { custom: { sensor: CbmSensorKey } } }).point
        const value = point.y ?? 0
        return tipHtml(point.name, [
          { label: 'Incidents', value, color: String(point.color) },
          { label: 'Share', value: `${total > 0 ? Math.round((value / total) * 1000) / 10 : 0}%` },
        ])
      },
    },
    series: [
      {
        type: 'pie',
        name: 'Incidents',
        data: keys.map((sensor) => ({
          name: CBM_CONFIG.sensors[sensor].label,
          y: bySensor[sensor],
          color: t.sensors[sensor],
          custom: { sensor },
        })),
      },
    ],
  }
}

/** Incidents per asset type with the value on each column. */
export function assetTypeOptions(types: string[], byAssetType: Record<string, number>, t: ChartTones): Options {
  return {
    chart: { type: 'column' },
    xAxis: { categories: types, labels: { style: { fontSize: '12px', color: t.secondary } } },
    yAxis: { title: { text: 'Incidents' } },
    plotOptions: {
      column: { maxPointWidth: 56, dataLabels: { enabled: true, style: dataLabelStyle(t) } },
    },
    tooltip: {
      formatter: function (this: unknown) {
        const i = tipIndex(this as TipContext)
        return tipHtml(types[i] ?? '', [{ label: 'Incidents', value: byAssetType[types[i]] ?? 0, color: t.accent }])
      },
    },
    series: [{ type: 'column', name: 'Incidents', data: types.map((type) => byAssetType[type]), color: t.accent }],
  }
}
