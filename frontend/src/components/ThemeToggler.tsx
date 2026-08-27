import { useEffect, useRef, useState } from 'react'
import { Moon, Sun } from 'lucide-react'
import { applyTheme, getStoredTheme, storeTheme, type Theme } from '../theme'

type DocumentWithVT = Document & {
  startViewTransition?: (callback: () => void) => { ready: Promise<void> }
}

/**
 * Sun/moon switch for the top nav. The swap runs inside a View Transition
 * and is revealed by a circle growing out of the button; browsers without
 * the API — and anyone who asked for reduced motion — get an instant flip.
 */
export function ThemeToggler() {
  const [theme, setTheme] = useState<Theme>(getStoredTheme)
  const buttonRef = useRef<HTMLButtonElement>(null)

  // The entry file already applied the stored theme; re-assert on mount so a
  // remount (StrictMode, HMR) can never leave the attribute out of sync.
  useEffect(() => {
    applyTheme(theme)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const toggle = () => {
    const next: Theme = theme === 'dark' ? 'light' : 'dark'
    const commit = () => {
      applyTheme(next)
      storeTheme(next)
      setTheme(next)
    }
    const doc = document as DocumentWithVT
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    const button = buttonRef.current
    if (!doc.startViewTransition || reduceMotion || !button) {
      commit()
      return
    }
    doc.startViewTransition(commit).ready.then(() => {
      const { top, left, width, height } = button.getBoundingClientRect()
      const x = left + width / 2
      const y = top + height / 2
      const radius = Math.hypot(
        Math.max(x, window.innerWidth - x),
        Math.max(y, window.innerHeight - y),
      )
      document.documentElement.animate(
        {
          clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`],
        },
        {
          // Slow-mo hook for the theme test — production always uses 480ms.
          duration: (window as { __vtSlow?: boolean }).__vtSlow ? 3000 : 480,
          easing: 'ease-in-out',
          pseudoElement: '::view-transition-new(root)',
        },
      )
    })
  }

  // No tooltip on purpose: the icon speaks for itself and a hover bubble in
  // the nav is noise. Screen readers still get the label.
  const label = `Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`
  return (
    <button
      ref={buttonRef}
      type="button"
      className="theme-btn"
      aria-label={label}
      title=""
      data-testid="theme-toggle"
      onClick={toggle}
    >
      {theme === 'dark' ? <Sun size={16} aria-hidden="true" /> : <Moon size={16} aria-hidden="true" />}
    </button>
  )
}
