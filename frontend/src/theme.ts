/**
 * Light/dark theming. design-sdk ships `[data-theme=dark]` overrides for its
 * own tokens, so setting the attribute on <html> re-themes every SDK
 * component (buttons, inputs, modal, drawer, tooltips) automatically. The
 * app's own chrome rides along because its palette aliases those same SDK
 * tokens — see the token layer at the top of features/inventory/inventory.css.
 */
export type Theme = 'light' | 'dark'

const KEY = 'cbm-theme'

/** Stored choice, else the OS preference. */
export function getStoredTheme(): Theme {
  try {
    const stored = localStorage.getItem(KEY)
    if (stored === 'dark' || stored === 'light') return stored
  } catch {
    // Private modes throw on storage access — fall through to the OS hint.
  }
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

export function applyTheme(theme: Theme): void {
  document.documentElement.setAttribute('data-theme', theme)
}

export function storeTheme(theme: Theme): void {
  try {
    localStorage.setItem(KEY, theme)
  } catch {
    // Not persisting is acceptable; the session still uses the choice.
  }
}
