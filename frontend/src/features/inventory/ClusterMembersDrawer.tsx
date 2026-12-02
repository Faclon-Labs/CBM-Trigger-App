import { Drawer, DrawerHeader, DrawerBody } from '@faclon-labs/design-sdk/Drawer'
import { Badge } from '@faclon-labs/design-sdk/Badge'
import { CBM_CONFIG } from '../../config/cbm'
import type { DerivedCluster } from '../../services/clusterConfig'
import { UNKNOWN_BUCKET } from '../../hooks/useInventoryFilters'
import { getUiSettingsSnapshot } from '../../services/uiSettings'

interface ClusterMembersDrawerProps {
  cluster: DerivedCluster | null
  onClose: () => void
}

/**
 * Right-hand panel for one cluster: the member devices the auto-formed
 * group holds right now. Read-only — membership is derived from each
 * device's area, asset type and effective limits, so the way to move a
 * device is to change those, not to edit a list here.
 */
export function ClusterMembersDrawer({ cluster, onClose }: ClusterMembersDrawerProps) {
  const sensorConfig = cluster ? CBM_CONFIG.sensors[cluster.sensor] : null
  return (
    <Drawer isOpen={cluster !== null} onDismiss={onClose} accessibilityLabel="Cluster members">
      {cluster && sensorConfig && (
        <>
          <DrawerHeader
            title={cluster.name}
            subtitle={`${cluster.rows.length} device${cluster.rows.length === 1 ? '' : 's'} · ${sensorConfig.label} ${cluster.limits.warning ?? '—'}/${cluster.limits.critical ?? '—'} ${sensorConfig.defaultUnit}`}
          />
          <DrawerBody>
            <div className="drawer-content">
              <section className="drawer-section">
                <h3 className="drawer-section-title">Member devices</h3>
                <p className="drawer-section-hint">
                  Grouped automatically by area{
                    getUiSettingsSnapshot().assetTypeEnabled ? ', asset type' : ''
                  } and {sensorConfig.label.toLowerCase()} limits. One alert per severity covers
                  every device below.
                </p>
                <ul className="cluster-member-list" data-testid="cluster-members">
                  {cluster.rows.map((row) => {
                    const channels = sensorConfig.sensorIds.filter((id) =>
                      (row.raw.sensors ?? []).some((s) => s.sensorId === id),
                    )
                    return (
                      <li key={row.devID} className="cluster-member">
                        <div className="cluster-member-main">
                          <span className="cluster-member-name">{row.devName}</span>
                          <span className="cluster-member-id">{row.devID}</span>
                        </div>
                        <div className="cluster-member-meta">
                          <span>{row.areas.length > 0 ? row.areas.join(', ') : UNKNOWN_BUCKET}</span>
                          {channels.length > 0 ? (
                            <Badge size="Small" label={channels.join(' · ')} />
                          ) : (
                            <Badge size="Small" color="Negative" label="no channel" />
                          )}
                        </div>
                      </li>
                    )
                  })}
                </ul>
              </section>
            </div>
          </DrawerBody>
        </>
      )}
    </Drawer>
  )
}
