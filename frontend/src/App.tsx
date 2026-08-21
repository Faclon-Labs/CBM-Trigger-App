import { ToastContainer } from '@faclon-labs/design-sdk/Toast'
import { Tabs, TabItem } from '@faclon-labs/design-sdk/Tabs'
import { Tooltip } from '@faclon-labs/design-sdk/Tooltip'
import { AuthProvider } from './auth/AuthProvider'
import { AuthGate } from './auth/AuthGate'
import { ErrorBoundary } from './components/ErrorBoundary'
import { InventoryPage } from './features/inventory/InventoryPage'
import { ThemeToggler } from './components/ThemeToggler'
import './App.css'

/** App-level navigation; "Alert Analysis" is a future page. */
function TopNavTabs() {
  return (
    <nav className="top-nav" aria-label="Application pages">
      <Tabs value="trigger-management" variant="Borderless" size="Medium">
        <TabItem value="trigger-management" label="Trigger Management" />
        <Tooltip bodyText="Coming soon" placement="Bottom">
          <TabItem value="alert-analysis" label="Alert Analysis" isDisabled />
        </Tooltip>
      </Tabs>
      {/* Lives in the nav so every page inherits it. */}
      <ThemeToggler />
    </nav>
  )
}

export default function App() {
  return (
    <ErrorBoundary>
      <ToastContainer position="bottom-right">
        <AuthProvider>
          <AuthGate>
            <div className="app-shell">
              <TopNavTabs />
              <InventoryPage />
            </div>
          </AuthGate>
        </AuthProvider>
      </ToastContainer>
    </ErrorBoundary>
  )
}
