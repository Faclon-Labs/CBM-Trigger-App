import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@faclon-labs/design-sdk/styles.css'
import './index.css'
import App from './App.tsx'
import { applyTheme, getStoredTheme } from './theme'
import { trackNavigationMode } from './keyboardNav'

// Before first paint: no flash of the wrong theme on reload.
applyTheme(getStoredTheme())
trackNavigationMode()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
