import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { MoreVertical } from 'lucide-react'
import { IconButton } from '@faclon-labs/design-sdk/IconButton'
import { DropdownMenu } from '@faclon-labs/design-sdk/DropdownMenu'

interface HeaderFilterProps {
  /** Accessible name for the trigger (default "Column actions"). */
  menuLabel?: string
  /** Menu content — ActionListItem children. */
  children: ReactNode
  /** Close the menu after any item click (single-select menus). */
  closeOnSelect?: boolean
  /** Trigger icon (default ⋮). */
  icon?: ReactNode
  /** Marks the trigger visually active (e.g. a value filter is applied). */
  isActive?: boolean
}

/**
 * Column-header action menu: a small ⋮ trigger inside a <th> opening a
 * DropdownMenu. The menu is position:fixed (anchored to the trigger rect) so
 * the table's overflow-x scroll container cannot clip it; it closes on
 * outside click and on any scroll.
 */
export function HeaderFilter({
  children,
  closeOnSelect = false,
  menuLabel = 'Column actions',
  icon,
  isActive = false,
}: HeaderFilterProps) {
  const [isOpen, setIsOpen] = useState(false)
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)
  const triggerRef = useRef<HTMLSpanElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  const toggle = () => {
    if (!isOpen) {
      const rect = triggerRef.current?.getBoundingClientRect()
      if (rect) setPos({ top: rect.bottom + 4, left: rect.left })
    }
    setIsOpen((open) => !open)
  }

  // Clamp the menu inside the viewport once its real width is measurable —
  // last-column menus (the escalation kebab) otherwise run off-screen.
  useEffect(() => {
    if (!isOpen || !pos) return
    const width = menuRef.current?.getBoundingClientRect().width ?? 0
    const maxLeft = window.innerWidth - width - 12
    if (width > 0 && pos.left > maxLeft) {
      setPos({ top: pos.top, left: Math.max(12, maxLeft) })
    }
  }, [isOpen, pos])

  useEffect(() => {
    if (!isOpen) return
    const onOutside = (event: MouseEvent) => {
      const target = event.target as Node
      if (!triggerRef.current?.contains(target) && !menuRef.current?.contains(target)) {
        setIsOpen(false)
      }
    }
    const onScroll = (event: Event) => {
      // Scrolling inside the open menu itself is fine; anything else moves
      // the anchor, so close.
      if (!(event.target instanceof Node) || !menuRef.current?.contains(event.target)) {
        setIsOpen(false)
      }
    }
    document.addEventListener('mousedown', onOutside)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      document.removeEventListener('mousedown', onOutside)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [isOpen])

  return (
    <>
      <span
        className={`header-filter-trigger${isActive ? ' is-active' : ''}`}
        ref={triggerRef}
      >
        <IconButton
          size="Small"
          emphasis="Subtle"
          isHighlighted
          icon={icon ?? <MoreVertical size={13} />}
          accessibilityLabel={menuLabel}
          onClick={toggle}
        />
      </span>
      {isOpen &&
        pos &&
        // Portaled to <body>: the sticky <th> creates a stacking context that
        // would otherwise paint over the menu.
        createPortal(
          <div
            className="header-filter-menu"
            style={{ top: pos.top, left: pos.left }}
            ref={menuRef}
            onClick={closeOnSelect ? () => setIsOpen(false) : undefined}
          >
            <DropdownMenu>{children}</DropdownMenu>
          </div>,
          document.body,
        )}
    </>
  )
}
