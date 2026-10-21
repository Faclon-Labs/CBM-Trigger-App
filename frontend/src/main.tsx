import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@faclon-labs/design-sdk/styles.css'
import './index.css'
import App from './App.tsx'
import { applyTheme, getStoredTheme } from './theme'
import { trackNavigationMode } from './keyboardNav'
import { exposeSettingsForDev } from './services/appSettings'
import { exposeAnalyticsForDev } from './features/analysis/analytics'

// Before first paint: no flash of the wrong theme on reload.
applyTheme(getStoredTheme())
trackNavigationMode()
// No settings UI yet — this is how tests reach the non-default branches.
exposeSettingsForDev()
exposeAnalyticsForDev()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
