/**
 * Marks <html data-nav="keyboard"> while the user is tabbing around, and
 * clears it on the next pointer interaction.
 *
 * :focus-visible cannot carry this on its own here: the design-sdk's select
 * triggers put focus on a real <input>, and Chrome treats every focused
 * input as focus-visible — so a plain mouse click would light up a focus
 * ring. Styles that should appear for keyboard users ONLY hang off this
 * attribute instead.
 */
export function trackNavigationMode(): void {
  const root = document.documentElement
  window.addEventListener(
    'keydown',
    (event) => {
      if (event.key === 'Tab') root.dataset.nav = 'keyboard'
    },
    true,
  )
  window.addEventListener(
    'pointerdown',
    () => {
      delete root.dataset.nav
    },
    true,
  )
}
