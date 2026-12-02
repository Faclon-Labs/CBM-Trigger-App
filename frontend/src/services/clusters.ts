import { api } from './iosense/api'
import { CBM_CONFIG, type CbmSensorKey } from '../config/cbm'
import type { DeviceInventoryRow } from './cbmParser'
import { serverMessage, type NotifexpResponse } from './triggers'
import { CLUSTER_TAG } from './clusterConfig'
import { djb2 } from './syncCore'

/**
 * Platform clusters (load-entities-gen) — the device groups the engine's
 * cluster alerts fan out over. Contracts (IOsense request specs,
 * 2026-11-30; error bodies arrive as HTTP 200 {success:false, errors}):
 *
 *   create:  POST /account/load-entities-gen
 *            {name, unit, devConfigs, tags} — name unique per account
 *            ("Cluster with name X already exists"); empty devConfigs
 *            rejected ("Please fill all fields").
 *   update:  PUT  /account/load-entities-gen — FULL replacement; _id and
 *            name required; re-syncs linked cluster alerts server-side;
 *            "Missing quota" when members grow past the trigger quota;
 *            "Load Entity does not exist." for a gone id.
 *   list:    PUT  /account/load-entities-gen/{page}/{limit} (1-based page)
 *            body {search:{tags:[…]}, projection, deviceProjection}
 *            → data.{totalCount, data[]}, devConfigs[].device populated.
 *   delete:  DELETE /account/load-entities-gen/{_id} — cascades the
 *            cluster's alerts and their fan-out; "No such cluster found".
 */

export interface PlatformDevConfig {
  /** UserDevice Mongo ObjectId (RawDevice._id). */
  device: string
  devType: string
  /** Live channel id on the device, e.g. "D35". */
  sensor: string
  percentage: number
  isProductionDevice: boolean
}

export interface PlatformCluster {
  _id: string
  name: string
  tags?: string[]
  unit?: string
  devConfigs?: {
    device: { _id?: string; devID?: string } | string | null
    sensor?: string
    devType?: string
  }[]
}

export const CLUSTER_GONE = 'stored platform cluster no longer exists'

interface ClusterWriteResponse extends NotifexpResponse {
  data?: { _id?: string }
}

export async function createPlatformCluster(body: {
  name: string
  unit: string
  devConfigs: PlatformDevConfig[]
  tags: string[]
}): Promise<string> {
  const response = await api.post<ClusterWriteResponse>('/account/load-entities-gen', body)
  if (!response.success) {
    throw new Error(serverMessage(response, 'cluster create returned success: false'))
  }
  const id = response.data?._id
  if (!id) throw new Error('cluster create returned no id')
  return id
}

export async function updatePlatformCluster(body: {
  _id: string
  name: string
  unit: string
  devConfigs: PlatformDevConfig[]
  tags: string[]
}): Promise<void> {
  const response = await api.put<ClusterWriteResponse>('/account/load-entities-gen', body)
  if (!response.success) {
    const message = serverMessage(response, 'cluster update returned success: false')
    throw new Error(/does not exist/i.test(message) ? CLUSTER_GONE : message)
  }
}

/** Delete a platform cluster; an already-gone one counts as done. */
export async function deletePlatformCluster(id: string): Promise<void> {
  const response = await api.delete<NotifexpResponse>(`/account/load-entities-gen/${id}`)
  if (!response.success) {
    const message = serverMessage(response, 'cluster delete returned success: false')
    if (/no such cluster/i.test(message)) return
    throw new Error(message)
  }
}

interface ClusterListResponse {
  success?: boolean
  data?: { totalCount?: number; data?: PlatformCluster[] }
}

const LIST_PAGE_SIZE = 200

/** Every cluster this app created (tagged CLUSTER_TAG), paged to the end. */
export async function listAppClusters(): Promise<PlatformCluster[]> {
  const all: PlatformCluster[] = []
  for (let page = 1; ; page++) {
    const response = await api.put<ClusterListResponse>(
      `/account/load-entities-gen/${page}/${LIST_PAGE_SIZE}`,
      {
        search: { tags: [CLUSTER_TAG] },
        sort: 'timeCreated',
        projection: 'name,tags,unit,devConfigs',
        deviceProjection: 'devID',
      },
    )
    if (!response?.success) {
      throw new Error('cluster list returned success: false')
    }
    const docs = response.data?.data ?? []
    all.push(...docs.filter((d): d is PlatformCluster => typeof d?._id === 'string'))
    const total = response.data?.totalCount ?? all.length
    if (docs.length === 0 || all.length >= total) return all
  }
}

/**
 * Desired devConfigs for one cluster: member × live channel of the
 * cluster's sensor. Devices without a platform id or without any channel
 * are warned about and left out — the alert simply cannot cover them.
 */
export function desiredDevConfigs(
  rows: DeviceInventoryRow[],
  sensor: CbmSensorKey,
  warnings: string[],
): PlatformDevConfig[] {
  const channelIds = CBM_CONFIG.sensors[sensor].sensorIds
  const configs: PlatformDevConfig[] = []
  for (const row of rows) {
    const id = row.raw._id
    if (!id) {
      warnings.push(`${row.devName}: no platform id on the device record — left out of the cluster`)
      continue
    }
    const onDevice = new Set((row.raw.sensors ?? []).map((s) => s.sensorId))
    const channels = channelIds.filter((channel) => onDevice.has(channel))
    if (channels.length === 0) {
      warnings.push(
        `${row.devName}: device has no ${sensor} channel — left out of the cluster`,
      )
      continue
    }
    for (const channel of channels) {
      configs.push({
        device: id,
        devType: row.devTypeID,
        sensor: channel,
        percentage: 100,
        isProductionDevice: false,
      })
    }
  }
  return configs
}

/** Cluster unit: the sensor's display unit (uniform across channels). */
export function clusterUnit(rows: DeviceInventoryRow[], sensor: CbmSensorKey): string {
  for (const row of rows) {
    const unit = row.units[sensor]
    if (unit) return unit
  }
  return CBM_CONFIG.sensors[sensor].defaultUnit
}

/** Fingerprint of the platform cluster the sync maintains. */
export function membersHashOf(
  name: string,
  unit: string,
  devConfigs: PlatformDevConfig[],
): string {
  const members = devConfigs
    .map((c) => `${c.device}|${c.sensor}|${c.devType}`)
    .sort()
  return djb2(JSON.stringify([name, unit, members]))
}
