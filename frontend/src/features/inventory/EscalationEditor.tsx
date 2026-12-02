import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Mail, MessageSquare, OctagonAlert, Repeat, Repeat1, TriangleAlert, User, Users } from 'lucide-react'
import { TextInput } from '@faclon-labs/design-sdk/TextInput'
import { Tag } from '@faclon-labs/design-sdk/Tag'
import { Checkbox } from '@faclon-labs/design-sdk/Checkbox'
import { Switch } from '@faclon-labs/design-sdk/Switch'
import { Tooltip } from '@faclon-labs/design-sdk/Tooltip'
import {
  channelFor,
  severityScopeFor,
  type AlertChannel,
  type AlertSeverityScope,
  type AlertType,
} from '../../services/alertConfig'
import { contactNameByKey, recipientKey, type Contact } from '../../services/contacts'
import { PillToggle } from './PillToggle'
import { fetchContactGroups, type ContactGroup } from '../../services/contactGroups'
import type { DurationDraft, PolicyDraft, PolicyDraftMode } from './escalationDraft'
import { pollRateLabel } from '../../services/appSettings'
import { formatMinutes } from './format'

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
  /**
   * Recipient keys whose channel is owned by an EARLIER slot of this policy.
   * Their control renders read-only here so one person keeps one channel
   * across the base and every escalation level.
   */
  lockedKeys?: Set<string>
}

/**
 * Read-only line under the duration input showing what the engine receives.
 * Base → occurrences at the configured poll rate. Escalation under the
 * 'baseRepeats' timing → the number of base repeats, which is the number the
 * user is really choosing.
 */
function ConditionHint({ field, mode }: { field: DurationDraft; mode: PolicyDraftMode }) {
  if (mode === 'level' && field.baseMinutes != null) {
    if (field.baseMultiple == null) return null
    const total = field.baseMultiple * field.baseMinutes
    return (
      <p className="occ-hint" data-testid="condition-hint">
        = {field.baseMultiple} × the {formatMinutes(field.baseMinutes)} base limit — fires{' '}
        {formatMinutes(total)} after the breach starts
      </p>
    )
  }
  if (field.derivedOcc == null) return null
  return (
    <p className="occ-hint" data-testid="condition-hint">
      ≈ {field.derivedOcc} occurrence{field.derivedOcc === 1 ? '' : 's'} at {pollRateLabel()} polling
    </p>
  )
}

/** Which addresses a contact actually has — drives which icons can appear. */
const reachOf = (contact: Contact) => ({ email: contact.email, mobile: contact.mobile })

/**
 * Warning / Critical scope picker for one selected recipient: which
 * severities alert this person. Same semantics as the channel pair — both
 * may be on, the last lit icon cannot be turned off (it flips to the other
 * severity instead), and the control is locked outside the owning slot.
 * Amber/red on-states so severity reads differently from the blue channel
 * icons at a glance.
 */
function SeverityPicker({
  scope,
  name,
  locked,
  onChange,
}: {
  scope: AlertSeverityScope
  name: string
  locked: boolean
  onChange: (next: AlertSeverityScope) => void
}) {
  const warningOn = scope !== 'critical'
  const criticalOn = scope !== 'warning'
  const toggle = (which: 'warning' | 'critical') => {
    const next =
      which === 'warning'
        ? warningOn
          ? 'critical'
          : criticalOn
            ? 'both'
            : 'warning'
        : criticalOn
          ? 'warning'
          : warningOn
            ? 'both'
            : 'critical'
    onChange(next)
  }
  const button = (which: 'warning' | 'critical', on: boolean, label: string, icon: ReactNode) => (
    <button
      type="button"
      data-severity={which}
      className={`channel-btn severity-${which}${on ? ' is-on' : ''}`}
      aria-pressed={on}
      aria-disabled={locked || undefined}
      aria-label={`${label} alerts for ${name}`}
      title={locked ? 'Severity is set where this recipient was first added' : `${label} alerts`}
      onClick={(e) => {
        e.stopPropagation()
        if (!locked) toggle(which)
      }}
    >
      {icon}
    </button>
  )
  return (
    <span className={`channel-picker${locked ? ' is-locked' : ''}`} data-severity="group">
      {button('warning', warningOn, 'Warning', <TriangleAlert size={13} />)}
      {button('critical', criticalOn, 'Critical', <OctagonAlert size={13} />)}
    </span>
  )
}

/**
 * Mail / SMS picker for one selected recipient. Independent toggles (a
 * recipient can be on both), but never zero: turning the last one off flips
 * to the other channel rather than leaving the recipient unreachable. An icon
 * the contact has no address for is not rendered at all.
 */
function ChannelPicker({
  channel,
  contact,
  locked,
  onChange,
}: {
  channel: AlertChannel
  contact: Contact
  locked: boolean
  onChange: (next: AlertChannel) => void
}) {
  const mailOn = channel !== 'sms'
  const smsOn = channel !== 'email'
  const toggle = (which: 'email' | 'sms') => {
    const next =
      which === 'email'
        ? mailOn
          ? 'sms'
          : smsOn
            ? 'both'
            : 'email'
        : smsOn
          ? 'email'
          : mailOn
            ? 'both'
            : 'sms'
    onChange(next)
  }
  const button = (which: 'email' | 'sms', on: boolean, label: string, icon: ReactNode) => (
    <button
      type="button"
      data-channel={which}
      className={`channel-btn${on ? ' is-on' : ''}`}
      aria-pressed={on}
      aria-disabled={locked || undefined}
      aria-label={`${label} ${contact.name}`}
      title={locked ? 'Channel is set where this recipient was first added' : label}
      onClick={(e) => {
        // The row's own click handler toggles selection — never let a
        // channel click bubble into it.
        e.stopPropagation()
        if (!locked) toggle(which)
      }}
    >
      {icon}
    </button>
  )
  return (
    <span className={`channel-picker${locked ? ' is-locked' : ''}`} data-channel="group">
      {contact.email != null && button('email', mailOn, 'Email', <Mail size={13} />)}
      {contact.mobile != null && button('sms', smsOn, 'SMS', <MessageSquare size={13} />)}
    </span>
  )
}

/**
 * Mail / SMS picker for a whole GROUP row: one click sets the channel on
 * every selected member at once (same buttons as the per-contact picker).
 * A button is ON only when every member who HAS that address is on it;
 * turning the last channel off re-routes each member to its other address
 * instead of stranding anyone (a mail-only member simply stays on mail).
 * Members whose channel is owned by an earlier slot are left untouched.
 */
function GroupChannelPicker({
  group,
  channels,
  lockedKeys,
  onChange,
}: {
  group: ContactGroup
  channels?: Record<string, AlertChannel>
  lockedKeys?: ReadonlySet<string>
  onChange: (key: string, next: AlertChannel) => void
}) {
  const channelOf = (member: Contact) =>
    channelFor(recipientKey(member), channels, reachOf(member))
  const withEmail = group.members.filter((m) => m.email != null)
  const withMobile = group.members.filter((m) => m.mobile != null)
  const mailOn = withEmail.length > 0 && withEmail.every((m) => channelOf(m) !== 'sms')
  const smsOn = withMobile.length > 0 && withMobile.every((m) => channelOf(m) !== 'email')
  const allLocked = group.members.every((m) => lockedKeys?.has(recipientKey(m)) ?? false)

  const setAll = (which: 'email' | 'sms', on: boolean) => {
    for (const member of group.members) {
      const key = recipientKey(member)
      if (lockedKeys?.has(key)) continue
      const current = channelOf(member)
      let next: AlertChannel = current
      if (which === 'email') {
        if (on) next = member.email == null ? current : current === 'sms' ? 'both' : 'email'
        else next = member.mobile == null ? current : 'sms'
      } else {
        if (on) next = member.mobile == null ? current : current === 'email' ? 'both' : 'sms'
        else next = member.email == null ? current : 'email'
      }
      if (next !== current) onChange(key, next)
    }
  }

  const button = (which: 'email' | 'sms', on: boolean, label: string, icon: ReactNode) => (
    <button
      type="button"
      data-channel={which}
      className={`channel-btn${on ? ' is-on' : ''}`}
      aria-pressed={on}
      aria-disabled={allLocked || undefined}
      aria-label={`${label} alerts for group ${group.title}`}
      title={
        allLocked
          ? 'Channels are set where these recipients were first added'
          : `${label} alerts for every member`
      }
      onClick={(e) => {
        e.stopPropagation()
        if (!allLocked) setAll(which, !on)
      }}
    >
      {icon}
    </button>
  )
  return (
    <span
      className={`channel-picker${allLocked ? ' is-locked' : ''}`}
      data-channel="group"
      data-testid="group-channel-picker"
    >
      {withEmail.length > 0 && button('email', mailOn, 'Email', <Mail size={13} />)}
      {withMobile.length > 0 && button('sms', smsOn, 'SMS', <MessageSquare size={13} />)}
    </span>
  )
}

/**
 * The notification form body (base and escalation levels alike): breach
 * duration + recipients. The engine occurrence value is derived from the
 * duration at the configured poll rate) and shown as a read-only hint.
 */
export function EscalationEditor({ draft, contacts, lockedKeys }: EscalationEditorProps) {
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

  // An SMS-only contact has no email to search on — match its number instead.
  const matches = (c: Contact, term: string) =>
    c.name.toLowerCase().includes(term) ||
    (c.email ?? '').toLowerCase().includes(term) ||
    (c.mobile ?? '').includes(term)

  const visible = useMemo(() => {
    const term = search.trim().toLowerCase()
    if (term === '') return contacts
    return contacts.filter((c) => matches(c, term))
  }, [contacts, search])

  const visibleGroups = useMemo(() => {
    const term = search.trim().toLowerCase()
    if (term === '') return groups
    return groups.filter(
      (g) => g.title.toLowerCase().includes(term) || g.members.some((m) => matches(m, term)),
    )
  }, [groups, search])

  const selected = new Set(recipients.map((r) => r.toLowerCase()))
  const isSelected = (contact: Contact) => selected.has(recipientKey(contact))
  // Mail is the default channel — except for an SMS-only contact, whose only
  // reachable address is the number.
  const defaultChannel = (contact: Contact): AlertChannel =>
    contact.email != null ? 'email' : 'sms'
  const toggleContact = (contact: Contact) => {
    const key = recipientKey(contact)
    if (selected.has(key)) draft.removeRecipient(key)
    else draft.addRecipient(key, defaultChannel(contact))
  }
  const groupChecked = (group: ContactGroup) => group.members.every(isSelected)
  const toggleGroup = (group: ContactGroup) => {
    if (groupChecked(group)) {
      for (const member of group.members) draft.removeRecipient(recipientKey(member))
    } else {
      for (const member of group.members) {
        if (!isSelected(member)) draft.addRecipient(recipientKey(member), defaultChannel(member))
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
      {/* What the engine will actually receive for this slot. The BASE counts
          datapoints at the poll rate; an escalation counts BASE REPEATS, so
          the two need different sentences. The poll rate is a setting — never
          write "10s" here. */}
      {!draft.split && !draft.warning.error && <ConditionHint field={draft.warning} mode={draft.mode} />}

      <div className="recipient-picker">
        <p className="recipient-label">Select Recipient</p>
        {recipients.length > 0 && (
          <div className="recipient-chips" data-testid="selected-recipients">
            {recipients.map((email) => (
              <Tag
                key={email}
                label={contactNameByKey(contacts, email)}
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
                    className={`recipient-row${isSelected(contact) ? ' is-selected' : ''}`}
                    onClick={(e) => {
                      // The checkbox and the channel/severity buttons handle
                      // themselves; only bare-row clicks toggle here.
                      if (
                        (e.target as HTMLElement).closest('input, label, [data-channel], [data-severity]')
                      ) {
                        return
                      }
                      toggleContact(contact)
                    }}
                  >
                    <Checkbox
                      aria-label={`Recipient ${contact.name}`}
                      checked={isSelected(contact)}
                      onChange={() => toggleContact(contact)}
                    />
                    <span className="recipient-avatar" aria-hidden="true">
                      {initials(contact.name)}
                    </span>
                    <span className="recipient-row-text">
                      <span className="recipient-row-name">{contact.name}</span>
                      {/* SMS-only contacts have no email — show the number instead. */}
                      <span className="recipient-row-email">{contact.email ?? contact.mobile}</span>
                    </span>
                    {isSelected(contact) && (
                      <>
                        <ChannelPicker
                          contact={contact}
                          channel={channelFor(recipientKey(contact), draft.channels, reachOf(contact))}
                          locked={lockedKeys?.has(recipientKey(contact)) ?? false}
                          onChange={(next) => draft.setChannel(recipientKey(contact), next)}
                        />
                        <SeverityPicker
                          name={contact.name}
                          scope={severityScopeFor(recipientKey(contact), draft.severities)}
                          locked={lockedKeys?.has(recipientKey(contact)) ?? false}
                          onChange={(next) => draft.setSeverity(recipientKey(contact), next)}
                        />
                      </>
                    )}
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
                      if ((e.target as HTMLElement).closest('input, label, [data-channel]')) return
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
                    {groupChecked(group) && (
                      <GroupChannelPicker
                        group={group}
                        channels={draft.channels}
                        lockedKeys={lockedKeys}
                        onChange={(key, next) => draft.setChannel(key, next)}
                      />
                    )}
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
