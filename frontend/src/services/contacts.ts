import { api } from './iosense/api'

/**
 * Account contacts for the recipient picker. CUSTOM endpoint (user-provided
 * spec, not in the MCP registry): GET /account/contact.
 */
export interface Contact {
  id: string
  name: string
  email: string
}

interface RawContact {
  _id: string
  name?: { first?: string; last?: string }
  emails?: string[]
}

interface ContactsResponse {
  success: boolean
  data: RawContact[]
}

let cache: Contact[] | null = null

export async function fetchContacts(): Promise<Contact[]> {
  if (cache) return cache
  const response = await api.get<ContactsResponse>('/account/contact')
  if (!response.success) {
    throw new Error('contact endpoint returned success: false')
  }
  cache = (response.data ?? [])
    .map((raw) => ({
      id: raw._id,
      name: [raw.name?.first, raw.name?.last].filter(Boolean).join(' ').trim() || (raw.emails?.[0] ?? ''),
      email: raw.emails?.[0] ?? '',
    }))
    .filter((c) => c.email)
  return cache
}

/** Display helper: resolve a stored recipient email to the contact's name. */
export function contactNameByEmail(contacts: Contact[], email: string | undefined): string {
  if (!email) return ''
  return contacts.find((c) => c.email.toLowerCase() === email.toLowerCase())?.name ?? email
}
