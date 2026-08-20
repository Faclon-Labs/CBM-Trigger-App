import { useEffect, useMemo, useState } from 'react'
import { User, Users } from 'lucide-react'
import { TextInput } from '@faclon-labs/design-sdk/TextInput'
import { Tag } from '@faclon-labs/design-sdk/Tag'
import { Checkbox } from '@faclon-labs/design-sdk/Checkbox'
import { contactNameByEmail, type Contact } from '../../services/contacts'
import { PillToggle } from './PillToggle'
import { fetchContactGroups, type ContactGroup } from '../../services/contactGroups'
import type { PolicyDraft } from './escalationDraft'

interface EscalationEditorProps {
  draft: PolicyDraft
  contacts: Contact[]
}

/**
 * The notification form body (base and escalation levels alike): breach
 * duration + recipients. The engine occurrence value is derived from the
 * duration (10s polling) and shown as a read-only hint.
 */
export function EscalationEditor({ draft, contacts }: EscalationEditorProps) {
  const { recipients, search } = draft
  // Contact groups (custom endpoint, cached) — tab hidden when none exist.
  const [groups, setGroups] = useState<ContactGroup[]>([])
  const [pickerTab, setPickerTab] = useState<'contacts' | 'groups'>('contacts')
  useEffect(() => {
    let live = true
    fetchContactGroups().then((list) => {
      if (live) setGroups(list)
    })
    return () => {
      live = false
    }
  }, [])

  const visible = useMemo(() => {
    const term = search.trim().toLowerCase()
    if (term === '') return contacts
    return contacts.filter(
      (c) => c.name.toLowerCase().includes(term) || c.email.toLowerCase().includes(term),
    )
  }, [contacts, search])

  const visibleGroups = useMemo(() => {
    const term = search.trim().toLowerCase()
    if (term === '') return groups
    return groups.filter(
      (g) =>
        g.title.toLowerCase().includes(term) ||
        g.members.some(
          (m) => m.name.toLowerCase().includes(term) || m.email.toLowerCase().includes(term),
        ),
    )
  }, [groups, search])

  const selected = new Set(recipients.map((r) => r.toLowerCase()))
  const toggleContact = (email: string) => {
    if (selected.has(email.toLowerCase())) draft.removeRecipient(email)
    else draft.addRecipient(email)
  }
  const groupChecked = (group: ContactGroup) =>
    group.members.every((m) => selected.has(m.email.toLowerCase()))
  const toggleGroup = (group: ContactGroup) => {
    if (groupChecked(group)) {
      for (const member of group.members) draft.removeRecipient(member.email)
    } else {
      for (const member of group.members) {
        if (!selected.has(member.email.toLowerCase())) draft.addRecipient(member.email)
      }
    }
  }

  return (
    <div className="escalation-form">
      <div className="buffer-row">
        <TextInput
          label="Alert when breached for more than"
          type="number"
          placeholder={draft.unit === 'hours' ? '1' : '30'}
          value={draft.amount}
          onChange={({ value }: { name: string; value: string }) => draft.setAmount(value)}
        />
        <div className="buffer-unit">
          <PillToggle
            options={[
              { value: 'minutes', label: 'Minutes' },
              { value: 'hours', label: 'Hours' },
            ]}
            value={draft.unit}
            onChange={(unit) => draft.setUnit(unit)}
          />
        </div>
      </div>
      {draft.derivedOcc != null && (
        <p className="occ-hint">
          ≈ {draft.derivedOcc} occurrence{draft.derivedOcc === 1 ? '' : 's'} at 10s polling
        </p>
      )}

      <div className="recipient-picker">
        <p className="recipient-label">Select Recipient</p>
        {recipients.length > 0 && (
          <div className="recipient-chips" data-testid="selected-recipients">
            {recipients.map((email) => (
              <Tag
                key={email}
                label={contactNameByEmail(contacts, email)}
                leadingIcon={<User size={14} />}
                onDismiss={() => draft.removeRecipient(email)}
              />
            ))}
          </div>
        )}
        {groups.length > 0 && (
          <div className="picker-tabs" role="tablist" data-testid="picker-tabs">
            <button
              type="button"
              role="tab"
              aria-selected={pickerTab === 'contacts'}
              className={`picker-tab${pickerTab === 'contacts' ? ' is-active' : ''}`}
              onClick={() => setPickerTab('contacts')}
            >
              <User size={13} aria-hidden="true" /> Contacts
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={pickerTab === 'groups'}
              className={`picker-tab${pickerTab === 'groups' ? ' is-active' : ''}`}
              onClick={() => setPickerTab('groups')}
            >
              <Users size={13} aria-hidden="true" /> Groups
            </button>
          </div>
        )}
        {contacts.length === 0 ? (
          <p className="recipient-empty">No contacts found on this account.</p>
        ) : (
          <>
            {(contacts.length > 6 || groups.length > 0) && (
              <TextInput
                label={pickerTab === 'groups' ? 'Search groups' : 'Search contacts'}
                type="search"
                placeholder={pickerTab === 'groups' ? 'Group or member' : 'Name or email'}
                value={search}
                onChange={({ value }: { name: string; value: string }) => draft.setSearch(value)}
              />
            )}
            {pickerTab === 'contacts' ? (
              <div className="recipient-list" data-testid="recipient-list">
                {visible.map((contact) => (
                  <div
                    key={contact.id}
                    className="recipient-row"
                    onClick={(e) => {
                      // The checkbox toggles itself; only bare-row clicks toggle here.
                      if ((e.target as HTMLElement).closest('input, label')) return
                      toggleContact(contact.email)
                    }}
                  >
                    <Checkbox
                      aria-label={`Recipient ${contact.name}`}
                      checked={selected.has(contact.email.toLowerCase())}
                      onChange={() => toggleContact(contact.email)}
                    />
                    <span className="recipient-row-text">
                      <span className="recipient-row-name">{contact.name}</span>
                      <span className="recipient-row-email">{contact.email}</span>
                    </span>
                  </div>
                ))}
                {visible.length === 0 && (
                  <p className="recipient-empty">No contacts match the search.</p>
                )}
              </div>
            ) : (
              <div className="recipient-list" data-testid="group-list">
                {visibleGroups.map((group) => (
                  <div
                    key={group.id}
                    className="recipient-row"
                    onClick={(e) => {
                      if ((e.target as HTMLElement).closest('input, label')) return
                      toggleGroup(group)
                    }}
                  >
                    <Checkbox
                      aria-label={`Group ${group.title}`}
                      checked={groupChecked(group)}
                      onChange={() => toggleGroup(group)}
                    />
                    <span className="recipient-row-text">
                      <span className="recipient-row-name">{group.title}</span>
                      <span className="recipient-row-email">
                        {group.members.length} member{group.members.length === 1 ? '' : 's'} ·{' '}
                        {group.members
                          .slice(0, 3)
                          .map((m) => m.name)
                          .join(', ')}
                        {group.members.length > 3 ? '…' : ''}
                      </span>
                    </span>
                  </div>
                ))}
                {visibleGroups.length === 0 && (
                  <p className="recipient-empty">No groups match the search.</p>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {draft.error && <p className="escalation-error">{draft.error}</p>}
    </div>
  )
}
