import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Download, type LucideIcon } from 'lucide-react'

export type CardTone = 'blue' | 'critical' | 'warning' | 'green' | 'violet' | 'gray'

/** Icon medallion that leads every card title — the KPI tile's icon box. */
export function IconChip({ icon: Icon, tone }: { icon: LucideIcon; tone: CardTone }) {
  return (
    <span className={`an-icon tone-${tone}`} aria-hidden="true">
      <Icon size={16} />
    </span>
  )
}

interface AnalysisCardProps {
  icon?: LucideIcon
  tone?: CardTone
  title: string
  /** Second line under the title: a scope or an interaction hint. */
  note?: ReactNode
  /** Right side of the header: legend, links, menus, inputs. */
  actions?: ReactNode
  className?: string
  testId?: string
  children: ReactNode
}

/** White panel with a titled header — the page's one container style. */
export function AnalysisCard({ icon, tone = 'blue', title, note, actions, className, testId, children }: AnalysisCardProps) {
  return (
    <section className={`an-card${className ? ` ${className}` : ''}`} data-testid={testId} aria-label={title}>
      <header className="an-card-head">
        <div className="an-card-head-main">
          {icon && <IconChip icon={icon} tone={tone} />}
          <div className="an-card-heading">
            <h3 className="an-card-title">{title}</h3>
            {note && <div className="an-card-note">{note}</div>}
          </div>
        </div>
        {actions && <div className="an-card-actions">{actions}</div>}
      </header>
      {children}
    </section>
  )
}

/** Dot legend for a chart card header. */
export function ChartLegend({ items }: { items: { label: string; color: string }[] }) {
  return (
    <ul className="an-legend" aria-label="Legend">
      {items.map((item) => (
        <li key={item.label} className="an-legend-item">
          <span className="an-legend-dot" style={{ background: item.color }} aria-hidden="true" />
          {item.label}
        </li>
      ))}
    </ul>
  )
}

/** Text link styled action ("View all →"). */
export function LinkButton({
  children,
  onClick,
  testId,
  expanded,
  className,
}: {
  children: ReactNode
  onClick: () => void
  testId?: string
  expanded?: boolean
  className?: string
}) {
  return (
    <button type="button" className={`an-link${className ? ` ${className}` : ''}`} onClick={onClick} data-testid={testId} aria-expanded={expanded}>
      {children}
    </button>
  )
}

export interface MenuItem {
  label: string
  onSelect: () => void
  disabled?: boolean
}

interface MenuButtonProps {
  icon: LucideIcon
  label: string
  items: MenuItem[]
  testId?: string
  className?: string
}

/** Icon button that opens a small keyboard-reachable menu (export formats, row actions). */
export function MenuButton({ icon: Icon, label, items, testId, className }: MenuButtonProps) {
  const [open, setOpen] = useState(false)
  const menuId = useId()
  const wrap = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent) => {
      if (!wrap.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])
  return (
    <div className={`an-menu-wrap${className ? ` ${className}` : ''}`} ref={wrap} onClick={(event) => event.stopPropagation()}>
      <button
        type="button"
        className="icon-button"
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        data-testid={testId}
        onClick={() => setOpen((v) => !v)}
      >
        <Icon size={15} />
      </button>
      {open && (
        <div className="an-menu" role="menu" id={menuId} aria-label={label}>
          {items.map((item) => (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              className="an-menu-item"
              disabled={item.disabled}
              onClick={() => {
                setOpen(false)
                item.onSelect()
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export type ChartExportFormat = 'PNG' | 'SVG' | 'CSV'

const EXPORT_FORMATS: { format: ChartExportFormat; label: string }[] = [
  { format: 'PNG', label: 'Download PNG image' },
  { format: 'SVG', label: 'Download SVG image' },
  { format: 'CSV', label: 'Download data as CSV' },
]

interface ChartCardProps {
  icon: LucideIcon
  tone?: CardTone
  title: string
  note?: ReactNode
  legend?: { label: string; color: string }[]
  /** Canvas height in px while loading (the chart sets its own once drawn). */
  height: number
  className?: string
  testId?: string
  loading?: boolean
  onExport?: (format: ChartExportFormat) => void
  /** Rendered beside the canvas (e.g. the donut's share list). */
  aside?: ReactNode
  children: ReactNode
}

/** Chart card: titled header with legend and download menu over a Highcharts canvas. */
export function ChartCard({ icon, tone, title, note, legend, height, className, testId, loading, onExport, aside, children }: ChartCardProps) {
  return (
    <AnalysisCard
      icon={icon}
      tone={tone}
      title={title}
      note={note}
      className={className}
      testId={testId}
      actions={
        legend || onExport ? (
          <>
            {legend && <ChartLegend items={legend} />}
            {onExport && !loading && (
              <MenuButton
                icon={Download}
                label={`Download ${title}`}
                items={EXPORT_FORMATS.map((item) => ({ label: item.label, onSelect: () => onExport(item.format) }))}
              />
            )}
          </>
        ) : undefined
      }
    >
      <div className="tile-body">
        <div className="tile-canvas">{loading ? <div className="tile-skeleton" style={{ height }} aria-hidden="true" /> : children}</div>
        {aside && !loading && <div className="tile-aside">{aside}</div>}
      </div>
    </AnalysisCard>
  )
}
