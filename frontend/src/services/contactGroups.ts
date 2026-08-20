import { api } from './iosense/api'
import type { Contact, PlatformContact } from './contacts'

/**
 * Contact groups — named clusters of contacts (per area / use case) used
 * for one-click recipient selection. CUSTOM endpoint (user-provided spec,
 * not in the MCP registry): GET /account/groupContact/fetch.
 *
 * Members are full platform contact documents, so a group member that is
 * absent from /account/contact still resolves in trigger payloads once the
 * page merges group members into its contact list.
 */
export interface ContactGroup {
  id: string
  title: string
  members: Contact[]
}

interface GroupContactResponse {
  success: boolean
  data?: { _id: string; title?: string; contacts?: PlatformContact[] }[]
}

function toContact(raw: PlatformContact): Contact | null {
  const email = raw.emails?.[0] ?? ''
  if (!email) return null
  return {
    id: raw._id,
    name:
      [raw.name?.first, raw.name?.last].filter(Boolean).join(' ').trim() || email,
    email,
    raw,
  }
}

let cache: ContactGroup[] | null = null
let inFlight: Promise<ContactGroup[]> | null = null

export function fetchContactGroups(): Promise<ContactGroup[]> {
  if (cache) return Promise.resolve(cache)
  if (!inFlight) {
    inFlight = api
      .get<GroupContactResponse>('/account/groupContact/fetch')
      .then((response) => {
        if (!response.success) throw new Error('groupContact returned success: false')
        cache = (response.data ?? [])
          .map((group) => ({
            id: group._id,
            title: group.title ?? 'Untitled group',
            members: (group.contacts ?? [])
              .map(toContact)
              .filter((c): c is Contact => c != null),
          }))
          .filter((g) => g.members.length > 0)
        return cache
      })
      .catch(() => {
        // No groups feature on this account → the picker hides the tab.
        cache = []
        return cache
      })
      .finally(() => {
        inFlight = null
      })
  }
  return inFlight
}

/** Contacts + group members, deduped by email (payload resolution source). */
export function mergeContacts(contacts: Contact[], groups: ContactGroup[]): Contact[] {
  const seen = new Set(contacts.map((c) => c.email.toLowerCase()))
  const merged = [...contacts]
  for (const group of groups) {
    for (const member of group.members) {
      const key = member.email.toLowerCase()
      if (!seen.has(key)) {
        seen.add(key)
        merged.push(member)
      }
    }
  }
  return merged
}
