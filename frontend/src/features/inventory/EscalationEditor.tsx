import { useEffect, useMemo, useState } from 'react'
import { Repeat, Repeat1, User, Users } from 'lucide-react'
import { TextInput } from '@faclon-labs/design-sdk/TextInput'
import { Tag } from '@faclon-labs/design-sdk/Tag'
import { Checkbox } from '@faclon-labs/design-sdk/Checkbox'
import { Switch } from '@faclon-labs/design-sdk/Switch'
import { Tooltip } from '@faclon-labs/design-sdk/Tooltip'
import type { AlertType } from '../../services/alertConfig'
import { contactNameByEmail, type Contact } from '../../services/contacts'
import { PillToggle } from './PillToggle'
import { fetchContactGroups, type ContactGroup } from '../../services/contactGroups'
import type { DurationDraft, PolicyDraft } from './escalationDraft'

/**
 * One duration field: number + unit toggle (+ the base's alert-type circle).
 * The label is rendered OUTSIDE the SDK input — its own header wraps at this
 * width, which used to push the input below the unit toggle.
 */
function DurationField({
  field,
  label,
  severity,
  alert,
}: {
  field: DurationDraft
  label: string
  /** Tints the label for a split slot; absent = the shared duration. */
  severity?: 'warning' | 'critical'
  /** Base mode only: nType for the severity this row configures. */
  alert?: { value: AlertType; onChange: (next: AlertType) => void; testId: string }
}) {
  return (
    <div className={`buffer-field${severity ? ` buffer-row-${severity}` : ''}`}>
      <p className="buffer-label">{label}</p>
      <div className="buffer-row">
        <TextInput
          label={label}
          type="number"
          placeholder={field.unit === 'hours' ? '1' : '30'}
          value={field.amount}
          validationState={field.error ? 'error' : 'none'}
          errorText={field.error ?? undefined}
          onChange={({ value }: { name: string; value: string }) => field.setAmount(value)}
        />
        <div className="buffer-unit">
          <PillToggle
            options={[
              { value: 'minutes', label: 'Minutes' },
              { value: 'hours', label: 'Hours' },
            ]}
            value={field.unit}
            onChange={(unit) => field.setUnit(unit)}
          />
        </div>
        {alert && <AlertTypeCircle {...alert} />}
      </div>
    </div>
  )
}

/**
 * Engine nType as one round button in the duration row: Repeat1 = alert
 * once on the crossing, Repeat = keep alerting while the breach lasts.
 */
function AlertTypeCircle({
  value,
  onChange,
  testId,
}: {
  value: AlertType
  onChange: (next: AlertType) => void
  testId: string
}) {
  const always = value === 'always'
  const label = always ? 'Alert always' : 'Alert once'
  return (
    <Tooltip
      bodyText={
        always
          ? 'Alerts on every reading while the limit stays breached — click for alert once'
          : 'Alerts once, when the limit is crossed — click for alert always'
      }
      placement="Bottom"
    >
      <button
        type="button"
        className={`alert-type-circle${always ? ' is-always' : ''}`}
        aria-pressed={always}
        aria-label={label}
        data-testid={testId}
        // Mouse clicks must not focus the button: the tooltip also opens on
        // focus and would sit over the row below after every toggle.
        // Keyboard focus (tab) still works and still shows the tooltip.
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => onChange(always ? 'once' : 'always')}
      >
        {always ? <Repeat size={16} aria-hidden="true" /> : <Repeat1 size={16} aria-hidden="true" />}
      </button>
    </Tooltip>
  )
}

/** "Devi lal gadri" → "DG"; used for the recipient avatar medallions. */
function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return '?'
  const first = parts[0][0]
  const last = parts.length > 1 ? parts[parts.length - 1][0] : ''
  return (first + last).toUpperCase()
}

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
      <label className="split-toggle">
        <Switch
          size="Small"
          isChecked={draft.split}
          accessibilityLabel="Different duration per severity"
          onChange={({ isChecked }: { isChecked: boolean }) => draft.setSplit(isChecked)}
        />
        <span>Different duration per severity</span>
      </label>

      {draft.split ? (
        <>
          <p className="buffer-caption">Alert when breached for more than</p>
          <DurationField
            field={draft.warning}
            label="Warning"
            severity="warning"
            alert={
              draft.mode === 'base'
                ? {
                    value: draft.alertType,
                    onChange: draft.setAlertType,
                    testId: 'alert-type-warning',
                  }
                : undefined
            }
          />
          <DurationField
            field={draft.critical}
            label="Critical"
            severity="critical"
            alert={
              draft.mode === 'base'
                ? {
                    value: draft.criticalAlertType,
                    onChange: draft.setCriticalAlertType,
                    testId: 'alert-type-critical',
                  }
                : undefined
            }
          />
        </>
      ) : (
        <DurationField
          field={draft.warning}
          label="Alert when breached for more than"
          alert={
            draft.mode === 'base'
              ? { value: draft.alertType, onChange: draft.setAlertType, testId: 'alert-type-warning' }
              : undefined
          }
        />
      )}
      {!draft.split && draft.warning.derivedOcc != null && !draft.warning.error && (
        <p className="occ-hint">
          ≈ {draft.warning.derivedOcc} occurrence{draft.warning.derivedOcc === 1 ? '' : 's'} at 10s
          polling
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
                    className={`recipient-row${selected.has(contact.email.toLowerCase()) ? ' is-selected' : ''}`}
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
                    <span className="recipient-avatar" aria-hidden="true">
                      {initials(contact.name)}
                    </span>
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
                    className={`recipient-row${groupChecked(group) ? ' is-selected' : ''}`}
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
                    <span className="recipient-avatar recipient-avatar-group" aria-hidden="true">
                      <Users size={13} />
                    </span>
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
