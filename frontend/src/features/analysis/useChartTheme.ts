import { useEffect, useMemo, useState } from 'react'
import type { Options } from 'highcharts'
import type { CbmSensorKey } from '../../config/cbm'

/**
 * Highcharts writes colours as SVG attributes, which cannot resolve CSS
 * variables, so every Trigger Management token the charts use is read as a
 * computed colour — and read again when the theme attribute on <html>
 * changes. Only plain tokens are probed: a color-mix() token computes to
 * `color(srgb …)`, which Highcharts cannot parse.
 */
export interface ChartTones {
  critical: string
  warning: string
  accent: string
  violet: string
  positive: string
  text: string
  secondary: string
  tertiary: string
  grid: string
  surface: string
  neutralFill: string
  sensors: Record<CbmSensorKey, string>
}

const RGB = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/

/** Same colour at a given opacity (rgb() input only; anything else passes through). */
export function alpha(color: string, value: number): string {
  const p = RGB.exec(color)
  return p ? `rgba(${p[1]}, ${p[2]}, ${p[3]}, ${value})` : color
}

function resolveCssColor(token: string, fallback: string): string {
  if (typeof document === 'undefined') return fallback
  const probe = document.createElement('span')
  probe.style.color = `var(${token})`
  probe.style.display = 'none'
  document.body.appendChild(probe)
  const color = getComputedStyle(probe).color
  probe.remove()
  return color && color !== 'rgba(0, 0, 0, 0)' ? color : fallback
}

export function resolveChartTones(): ChartTones {
  return {
    critical: resolveCssColor('--tone-negative', '#d01e11'),
    warning: resolveCssColor('--tone-notice', '#c75300'),
    accent: resolveCssColor('--tone-accent', '#1364f1'),
    violet: resolveCssColor('--tone-violet', '#7c3aed'),
    positive: resolveCssColor('--tone-positive', '#00753b'),
    text: resolveCssColor('--text-default-primary', '#050505'),
    secondary: resolveCssColor('--text-default-secondary', '#292f32'),
    tertiary: resolveCssColor('--text-default-tertiary', '#616d75'),
    grid: resolveCssColor('--border-gray-subtle', '#dee1e3'),
    surface: resolveCssColor('--surface-default', '#ffffff'),
    neutralFill: resolveCssColor('--surface-raised', '#eef0f1'),
    // Sensor hues never reuse the severity reds/ambers.
    sensors: {
      velocity: resolveCssColor('--sensor-velocity', '#1364f1'),
      acceleration: resolveCssColor('--sensor-acceleration', '#7c3aed'),
      noise: resolveCssColor('--sensor-noise', '#0e9384'),
      temperature: resolveCssColor('--sensor-temperature', '#64748b'),
    },
  }
}

export const CHART_FONT = "'Inter Variable', Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif"

function baseOptions(t: ChartTones): Options {
  const labelStyle = { fontSize: '11px', color: t.tertiary }
  return {
    chart: {
      backgroundColor: 'transparent',
      animation: false,
      spacing: [8, 4, 4, 4],
      style: { fontFamily: CHART_FONT },
      zooming: { type: undefined, singleTouch: false },
    },
    title: { text: undefined },
    subtitle: { text: undefined },
    credits: { enabled: false },
    legend: { enabled: false },
    exporting: { buttons: { contextButton: { enabled: false } }, fallbackToExportServer: false },
    accessibility: { enabled: true },
    lang: { noData: 'No alerts in scope.' },
    noData: { style: { fontSize: '12px', fontWeight: '400', color: t.tertiary } },
    xAxis: {
      lineColor: t.grid,
      tickColor: t.grid,
      gridLineColor: t.grid,
      labels: { style: labelStyle },
      title: { style: labelStyle },
    },
    yAxis: {
      gridLineColor: t.grid,
      allowDecimals: false,
      labels: { style: labelStyle },
      title: { style: labelStyle },
    },
    plotOptions: {
      series: {
        animation: false,
        cursor: 'pointer',
        borderWidth: 0,
        states: { inactive: { opacity: 1 }, hover: { brightness: -0.06 } },
      },
      column: { borderRadius: 4 },
      bar: { borderRadius: 4 },
    },
    tooltip: {
      useHTML: true,
      outside: true,
      backgroundColor: 'transparent',
      borderWidth: 0,
      shadow: false,
      padding: 0,
      hideDelay: 80,
      style: { fontFamily: CHART_FONT },
    },
  }
}

export interface ChartTheme {
  tones: ChartTones
  base: Options
}

/** Trigger Management tones + the shared chart canvas, refreshed on a light/dark switch. */
export function useChartTheme(): ChartTheme {
  const [tones, setTones] = useState<ChartTones>(() => resolveChartTones())
  useEffect(() => {
    const observer = new MutationObserver(() => setTones(resolveChartTones()))
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => observer.disconnect()
  }, [])
  return useMemo(() => ({ tones, base: baseOptions(tones) }), [tones])
}

const escapeHtml = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

export interface TipRow {
  label: string
  value: number | string
  color?: string
  bold?: boolean
}

/** Hover card markup, styled by `.hc-tip` (TM dropdown look). */
export function tipHtml(header: string, rows: TipRow[], hint = 'Click for details'): string {
  return (
    `<div class="hc-tip"><div class="hc-tip-head">${escapeHtml(header)}</div>` +
    rows
      .map(
        (row) =>
          `<div class="hc-tip-row${row.bold ? ' is-total' : ''}">` +
          (row.color ? `<span class="hc-tip-dot" style="background:${escapeHtml(row.color)}"></span>` : '') +
          `<span class="hc-tip-label">${escapeHtml(row.label)}</span>` +
          `<span class="hc-tip-value">${escapeHtml(typeof row.value === 'number' ? row.value.toLocaleString('en-US') : row.value)}</span></div>`,
      )
      .join('') +
    (hint ? `<div class="hc-tip-hint">${escapeHtml(hint)}</div>` : '') +
    '</div>'
  )
}
