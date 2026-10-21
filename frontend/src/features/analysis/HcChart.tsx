import { useEffect, useMemo, useRef } from 'react'
import HighchartsReactModule, { type HighchartsReactRefObject } from 'highcharts-react-official'
import type { Chart, Options, Point } from 'highcharts'
import { Highcharts } from './highchartsSetup'

// The package is a UMD bundle: depending on the bundler's CJS interop the
// default import is the component or a namespace holding it.
const HighchartsReact =
  (HighchartsReactModule as unknown as { default?: typeof HighchartsReactModule }).default ?? HighchartsReactModule

/** Viewport box of the clicked mark — where the detail card attaches. */
export type PointAnchor = { left: number; top: number; right: number; bottom: number; width: number; height: number }

export type PointClickHandler = (point: Point, anchor: PointAnchor) => void

interface HcChartProps {
  /** Shared canvas (useChartTheme().base) — chart options merge over it. */
  base: Options
  options: Options
  height: number
  onPointClick?: PointClickHandler
  /** Fires with the live instance on creation (export menu). */
  onReady?: (chart: Chart) => void
  ariaLabel: string
  testId?: string
}

function anchorOf(point: Point): PointAnchor {
  const element = (point as Point & { graphic?: { element?: Element } }).graphic?.element
  if (element) {
    const r = element.getBoundingClientRect()
    if (r.width > 0 || r.height > 0) return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
  }
  const box = point.series.chart.container.getBoundingClientRect()
  const x = box.left + point.series.chart.plotLeft + (point.plotX ?? 0)
  const y = box.top + point.series.chart.plotTop + (point.plotY ?? 0)
  return { left: x, top: y, right: x, bottom: y, width: 0, height: 0 }
}

/**
 * Raw Highcharts canvas. Point clicks go through a ref so a new handler
 * never forces a chart update; a ResizeObserver reflows the chart when its
 * grid cell changes width (Highcharts itself only follows window resizes).
 */
export function HcChart({ base, options, height, onPointClick, onReady, ariaLabel, testId }: HcChartProps) {
  const ref = useRef<HighchartsReactRefObject>(null)
  const wrap = useRef<HTMLDivElement>(null)
  const clickRef = useRef(onPointClick)
  const readyRef = useRef(onReady)
  useEffect(() => {
    clickRef.current = onPointClick
    readyRef.current = onReady
  })

  const merged = useMemo<Options>(
    () =>
      Highcharts.merge(base, options, {
        chart: { height },
        accessibility: { description: ariaLabel },
        plotOptions: {
          series: {
            point: {
              events: {
                click: function (this: Point) {
                  clickRef.current?.(this, anchorOf(this))
                },
              },
            },
          },
        },
      }),
    [base, options, height, ariaLabel],
  )

  useEffect(() => {
    const el = wrap.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      const chart = ref.current?.chart
      if (chart) chart.reflow()
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  return (
    <div className="hc-canvas" ref={wrap} style={{ height }} data-testid={testId}>
      <HighchartsReact
        ref={ref}
        highcharts={Highcharts}
        options={merged}
        updateArgs={[true, true, false]}
        containerProps={{ style: { height: '100%', width: '100%' } }}
        callback={(chart: Chart) => readyRef.current?.(chart)}
      />
    </div>
  )
}
