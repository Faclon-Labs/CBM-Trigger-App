import { api } from './iosense/api'

/**
 * Account contacts for the recipient picker. CUSTOM endpoint (user-provided
 * spec, not in the MCP registry): GET /account/contact.
 *
 * The trigger engine (POST /account/notifexp) wants FULL platform contact
 * objects in selectedContacts, so the raw document is retained on each
 * Contact — the picker keeps using the flattened id/name/email fields.
 */
export interface ContactMobile {
  _id?: string
  number?: string
  internationalNumber?: string
  dialCode?: string
  countryCode?: string
  e164Number?: string
  name?: string
}

/** Raw platform contact document, kept verbatim for trigger payloads. */
export interface PlatformContact {
  _id: string
  name?: { first?: string; last?: string }
  emails?: string[]
  mobiles?: ContactMobile[]
  whatsapp?: unknown[]
  calls?: unknown[]
}

export interface Contact {
  id: string
  name: string
  email: string
  raw: PlatformContact
}

interface ContactsResponse {
  success: boolean
  data: PlatformContact[]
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
      raw,
    }))
    .filter((c) => c.email)
  return cache
}

/** Display helper: resolve a stored recipient email to the contact's name. */
export function contactNameByEmail(contacts: Contact[], email: string | undefined): string {
  if (!email) return ''
  return contactByEmail(contacts, email)?.name ?? email
}

/** Resolve a stored recipient email to the full contact (case-insensitive). */
export function contactByEmail(contacts: Contact[], email: string | undefined): Contact | undefined {
  if (!email) return undefined
  const needle = email.toLowerCase()
  return contacts.find((c) => c.email.toLowerCase() === needle)
}
