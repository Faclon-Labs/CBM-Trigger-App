import { lazy, Suspense, useState } from 'react'
import { ToastContainer } from '@faclon-labs/design-sdk/Toast'
import { Tabs, TabItem } from '@faclon-labs/design-sdk/Tabs'
import { AuthProvider } from './auth/AuthProvider'
import { AuthGate } from './auth/AuthGate'
import { ErrorBoundary } from './components/ErrorBoundary'
import { InventoryPage, type FocusRequest } from './features/inventory/InventoryPage'
import { ThemeToggler } from './components/ThemeToggler'
import type { CbmSensorKey } from './config/cbm'
import './App.css'

/** Own chunk: the chart library only loads when the analysis tab opens. */
const AnalysisPage = lazy(() =>
  import('./features/analysis/AnalysisPage').then((m) => ({ default: m.AnalysisPage })),
)

type PageTab = 'trigger-management' | 'alert-analysis'

function TopNavTabs({ tab, onChange }: { tab: PageTab; onChange: (tab: PageTab) => void }) {
  return (
    <nav className="top-nav" aria-label="Application pages">
      <Tabs
        value={tab}
        onChange={(value: string) => onChange(value as PageTab)}
        variant="Borderless"
        size="Medium"
      >
        <TabItem value="trigger-management" label="Trigger Management" />
        <TabItem value="alert-analysis" label="Alert Analysis" />
      </Tabs>
      {/* Lives in the nav so every page inherits it. */}
      <ThemeToggler />
    </nav>
  )
}

function PageFallback() {
  return (
    <div className="page-loader" data-testid="page-loader" aria-hidden="true">
      <div className="page-loader-bar" />
    </div>
  )
}

export default function App() {
  const [tab, setTab] = useState<PageTab>('trigger-management')
  const [focusRequest, setFocusRequest] = useState<FocusRequest | null>(null)

  const openDevice = (devID: string, sensor: CbmSensorKey) => {
    setFocusRequest((prev) => ({ devID, sensor, seq: (prev?.seq ?? 0) + 1 }))
    setTab('trigger-management')
  }

  return (
    <ErrorBoundary>
      <ToastContainer position="bottom-right">
        <AuthProvider>
          <AuthGate>
            <div className="app-shell">
              <TopNavTabs tab={tab} onChange={setTab} />
              {/* The trigger page stays mounted while hidden: its config hook
                  owns the engine-sync bridge and the pending save timer. */}
              <div hidden={tab !== 'trigger-management'} className="page-slot">
                <InventoryPage request={focusRequest} />
              </div>
              {tab === 'alert-analysis' && (
                <Suspense fallback={<PageFallback />}>
                  <AnalysisPage onOpenDevice={openDevice} />
                </Suspense>
              )}
            </div>
          </AuthGate>
        </AuthProvider>
      </ToastContainer>
    </ErrorBoundary>
  )
}
