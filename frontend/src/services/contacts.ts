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
  /** null when the platform document carries no email (SMS-only contact). */
  email: string | null
  /** First usable number from `raw.mobiles`; null when there is none. */
  mobile: string | null
  raw: PlatformContact
}

interface ContactsResponse {
  success: boolean
  data: PlatformContact[]
}

/** First number a contact can actually be texted on, in preference order. */
function firstMobile(raw: PlatformContact): string | null {
  for (const mobile of raw.mobiles ?? []) {
    const number = (mobile.e164Number ?? mobile.internationalNumber ?? mobile.number ?? '').trim()
    if (number) return number
  }
  return null
}

/**
 * Flatten a platform document. Returns null for a contact that can be reached
 * on NEITHER channel — anything with an email or a number is kept, so an
 * SMS-only contact stays selectable.
 */
export function toContact(raw: PlatformContact): Contact | null {
  const email = (raw.emails?.[0] ?? '').trim() || null
  const mobile = firstMobile(raw)
  if (!email && !mobile) return null
  const name = [raw.name?.first, raw.name?.last].filter(Boolean).join(' ').trim()
  return { id: raw._id, name: name || email || mobile || raw._id, email, mobile, raw }
}

/**
 * The stable key a stored recipient is written as. An email-bearing contact
 * keys by its lowercased email — the same string every pre-existing config
 * already holds, so nothing needs migrating — and an SMS-only contact, having
 * no email, keys by its platform id instead.
 */
export function recipientKey(contact: Contact): string {
  return contact.email?.toLowerCase() ?? contact.id
}

let cache: Contact[] | null = null

export async function fetchContacts(): Promise<Contact[]> {
  if (cache) return cache
  const response = await api.get<ContactsResponse>('/account/contact')
  if (!response.success) {
    throw new Error('contact endpoint returned success: false')
  }
  cache = (response.data ?? []).map(toContact).filter((c): c is Contact => c != null)
  return cache
}

/** Display helper: resolve a stored recipient key to the contact's name. */
export function contactNameByKey(contacts: Contact[], key: string | undefined): string {
  if (!key) return ''
  return contactByKey(contacts, key)?.name ?? key
}

/** Resolve a stored recipient key — lowercased email, or contact id. */
export function contactByKey(contacts: Contact[], key: string | undefined): Contact | undefined {
  if (!key) return undefined
  const needle = key.toLowerCase()
  return contacts.find((c) => c.email?.toLowerCase() === needle || c.id === key)
}
