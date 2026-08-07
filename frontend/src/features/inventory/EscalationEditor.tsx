import { useMemo } from 'react'
import { User } from 'lucide-react'
import { TextInput } from '@faclon-labs/design-sdk/TextInput'
import { Tag } from '@faclon-labs/design-sdk/Tag'
import { Checkbox } from '@faclon-labs/design-sdk/Checkbox'
import { SwitchButtonGroup, SwitchButtonBase } from '@faclon-labs/design-sdk/SwitchButton'
import { contactNameByEmail, type Contact } from '../../services/contacts'
import type { EscalationDraft } from './escalationDraft'

interface EscalationEditorProps {
  draft: EscalationDraft
  contacts: Contact[]
}

/** The escalation form body — buffer duration + recipient picker. */
export function EscalationEditor({ draft, contacts }: EscalationEditorProps) {
  const { recipients, search } = draft

  const visible = useMemo(() => {
    const term = search.trim().toLowerCase()
    if (term === '') return contacts
    return contacts.filter(
      (c) => c.name.toLowerCase().includes(term) || c.email.toLowerCase().includes(term),
    )
  }, [contacts, search])

  const selected = new Set(recipients.map((r) => r.toLowerCase()))
  const toggleContact = (email: string) => {
    if (selected.has(email.toLowerCase())) draft.removeRecipient(email)
    else draft.addRecipient(email)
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
          <SwitchButtonGroup>
            <SwitchButtonBase
              type="Text"
              label="Minutes"
              isActive={draft.unit === 'minutes'}
              onClick={() => draft.setUnit('minutes')}
            />
            <SwitchButtonBase
              type="Text"
              label="Hours"
              isActive={draft.unit === 'hours'}
              onClick={() => draft.setUnit('hours')}
            />
          </SwitchButtonGroup>
        </div>
      </div>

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
        {contacts.length === 0 ? (
          <p className="recipient-empty">No contacts found on this account.</p>
        ) : (
          <>
            {contacts.length > 6 && (
              <TextInput
                label="Search contacts"
                type="search"
                placeholder="Name or email"
                value={search}
                onChange={({ value }: { name: string; value: string }) => draft.setSearch(value)}
              />
            )}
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
          </>
        )}
      </div>

      {draft.error && <p className="escalation-error">{draft.error}</p>}
    </div>
  )
}
