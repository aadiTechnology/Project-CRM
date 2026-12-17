import EditOutlinedIcon from '@mui/icons-material/EditOutlined'
import {
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Drawer,
  IconButton,
  MenuItem,
  Stack,
  TextField,
  Tooltip,
  Typography,
  useMediaQuery,
} from '@mui/material'
import { useTheme } from '@mui/material/styles'
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { ConfirmDialog } from '../../components/common/ConfirmDialog'
import { DeleteIconButton } from '../../components/common/DeleteIconButton'
import { isDuplicateBuiltinLeadField, resolveCallSummary } from '../../lead-fields/builtinLabels'
import type { LeadField, LeadFieldList } from '../../lead-fields/types'
import { OPTION_TYPES } from '../../lead-fields/types'
import {
  CUSTOM_STEP,
  FollowupPlanStep,
  gapForStep,
} from '../../followup-plan/plan'
import {
  addDaysIso,
  dateInputToIsoNoon,
  formatEnquiryDate,
  isoToDateInput,
} from '../../leads/lead-dates'
import {
  LEAD_SOURCES,
  LEAD_STATUSES,
  Lead,
  LeadPriority,
  LeadStatus,
  PRIORITY_LABEL,
  STATUS_LABEL,
  STATUS_TONE,
} from '../../leads/types'
import { ApiError } from '../../services/api/errors'
import { api } from '../../services/api/client'

export type LeadOwnerOption = {
  id: string
  full_name: string
}

type DrawerForm = {
  full_name: string
  mobile: string
  email: string
  city: string
  requirement: string
  call_summary: string
  lead_source: string
  priority: LeadPriority
  status: LeadStatus
  enquiry_date: string
  owner_id: string
  extra_values: Record<string, string>
}

type ActionKind = 'noanswer' | null

function formFromLead(lead: Lead): DrawerForm {
  const extras: Record<string, string> = {}
  for (const [key, value] of Object.entries(lead.extra_values ?? {})) {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      extras[key] = String(value)
    } else if (Array.isArray(value)) {
      extras[key] = value.map(String).join(', ')
    }
  }
  return {
    full_name: lead.full_name,
    mobile: lead.mobile,
    email: lead.email ?? '',
    city: lead.city ?? '',
    requirement: lead.requirement ?? '',
    call_summary: '',
    lead_source: lead.lead_source ?? '',
    priority: lead.priority,
    status: lead.status,
    enquiry_date: (lead.enquiry_date ?? '').slice(0, 10),
    owner_id: lead.owner_id,
    extra_values: extras,
  }
}

type LeadCallItem = {
  id: string
  user_name: string
  outcome: string
  summary: string | null
  created_at: string
}

type Props = {
  lead: Lead | null
  canUpdate: boolean
  canAssign?: boolean
  canDelete?: boolean
  owners?: LeadOwnerOption[]
  plan: FollowupPlanStep[]
  onClose: () => void
  onChanged: (message: string) => Promise<void>
  onEditPlan?: () => void
}

function earlierNote(lead: Lead): string {
  return resolveCallSummary(lead.call_summary, lead.extra_values)
}

const NOTE_LABELS = new Set([
  'call summary',
  'follow-up notes',
  'follow up notes',
  'remarks',
  'discussion summary',
  'comment',
  'comments',
  'note',
  'notes',
  'call notes',
  'call note',
])

const NOTE_KEYS = new Set(['follow_up_notes', 'followup_notes', 'remarks', 'comments', 'notes', 'call_summary'])

function extraHistoryNotes(lead: Lead, fields: LeadField[]): string[] {
  const notes: string[] = []
  const seen = new Set<string>()
  const add = (value: string) => {
    const text = value.trim()
    if (!text || seen.has(text)) return
    seen.add(text)
    notes.push(text)
  }
  add(earlierNote(lead))
  for (const field of fields) {
    const label = field.label.trim().toLowerCase()
    if (!NOTE_LABELS.has(label) && !NOTE_KEYS.has(field.key)) continue
    const raw = lead.extra_values?.[field.key]
    if (typeof raw === 'string' || typeof raw === 'number') add(String(raw))
  }
  return notes
}

function structuredHistory(summary: string) {
  const lines = historyLines(summary)
  if (lines.length < 2 || lines.every((line) => line.title === 'Imported note')) return null
  return lines
}

function historyLines(note: string): { title: string; message: string }[] {
  return note
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const splitAt = line.indexOf(':')
      if (splitAt <= 0 || splitAt > 40) return { title: 'Imported note', message: line }
      const message = line.slice(splitAt + 1).trim()
      return { title: line.slice(0, splitAt).trim(), message: message || line }
    })
}

function formatHistoryDate(value: string | null | undefined): string {
  if (!value) return ''
  const trimmed = value.trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed) || /^\d{4}-\d{2}-\d{2}T00:00:00/.test(trimmed)) {
    const formatted = formatEnquiryDate(trimmed)
    return formatted === '—' ? '' : formatted
  }
  const date = new Date(trimmed)
  if (Number.isNaN(date.getTime())) {
    const formatted = formatEnquiryDate(trimmed)
    return formatted === '—' ? '' : formatted
  }
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
}

function importedHistoryDate(title: string, lead: Lead): string {
  const laterFollowup = /\bfollow/i.test(title) && /\b(2nd|2|second|3rd|third)\b/i.test(title)
  const raw = laterFollowup
    ? lead.next_followup_at || lead.enquiry_date || lead.created_at
    : lead.enquiry_date || lead.created_at
  return formatHistoryDate(raw)
}

const historyRowSx = {
  py: 1,
  borderBottom: '1px solid',
  borderColor: 'divider',
  '&:last-child': { borderBottom: 0 },
} as const

function formatActivityAt(value: string) {
  return formatHistoryDate(value) || value
}

type TeamBoardPeople = {
  people: { id: string; full_name: string; role: string; company_id: string | null }[]
}

export function ReminderLeadDrawer({
  lead,
  canUpdate,
  canAssign = false,
  canDelete = false,
  owners: ownersProp,
  plan,
  onClose,
  onChanged,
}: Props) {
  const theme = useTheme()
  const phone = useMediaQuery(theme.breakpoints.down('md'))
  const open = Boolean(lead)

  const [form, setForm] = useState<DrawerForm | null>(null)
  const [fields, setFields] = useState<LeadField[]>([])
  const [calls, setCalls] = useState<LeadCallItem[]>([])
  const [saving, setSaving] = useState(false)
  const [localError, setLocalError] = useState('')
  const [action, setAction] = useState<ActionKind>(null)
  const [actionNote, setActionNote] = useState('')
  const [customDueDate, setCustomDueDate] = useState('')
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false)
  const [confirmClearOpen, setConfirmClearOpen] = useState(false)
  const [loadedOwners, setLoadedOwners] = useState<LeadOwnerOption[]>([])
  const [editCall, setEditCall] = useState<LeadCallItem | null>(null)
  const [deleteCallTarget, setDeleteCallTarget] = useState<LeadCallItem | null>(null)
  const thisCallFieldRef = useRef<HTMLDivElement | null>(null)

  const owners = useMemo(() => {
    if (ownersProp && ownersProp.length > 0) return ownersProp
    return loadedOwners
  }, [ownersProp, loadedOwners])

  const loadCalls = useCallback(async (leadId: string) => {
    try {
      const result = await api.get<{ items: LeadCallItem[] }>(`/api/v1/leads/${leadId}/calls`)
      setCalls(result.data.items)
    } catch {
      setCalls([])
    }
  }, [])

  useEffect(() => {
    if (!lead) {
      setForm(null)
      setFields([])
      setCalls([])
      setLocalError('')
      setAction(null)
      setCustomDueDate('')
      setLoadedOwners([])
      setEditCall(null)
      return
    }
    setForm(formFromLead(lead))
    setLocalError('')
    setAction(null)
    setEditCall(null)
    setCustomDueDate(isoToDateInput(lead.next_followup_at))
    void loadCalls(lead.id)
    void (async () => {
      if (!lead.project_id) {
        setFields([])
        return
      }
      try {
        const result = await api.get<LeadFieldList>(`/api/v1/lead-fields?project_id=${lead.project_id}`)
        setFields(result.data.items.filter((field) => field.is_active))
      } catch {
        setFields([])
      }
    })()
    if (canAssign && !(ownersProp && ownersProp.length > 0)) {
      void (async () => {
        try {
          const query = lead.company_id ? `?company_id=${lead.company_id}` : ''
          const result = await api.get<TeamBoardPeople>(`/api/v1/team${query}`)
          setLoadedOwners(
            result.data.people
              .filter((person) => person.role === 'SALESPERSON')
              .map((person) => ({ id: person.id, full_name: person.full_name })),
          )
        } catch {
          setLoadedOwners([])
        }
      })()
    }
  }, [lead, loadCalls, canAssign, ownersProp])

  const statusTone = lead ? STATUS_TONE[lead.status] ?? STATUS_TONE.new : STATUS_TONE.new

  const closed = lead ? lead.status === 'won' || lead.status === 'lost' : false

  const patch = useCallback(
    async (body: Record<string, unknown>, message: string, closeDrawer = false) => {
      if (!lead) return
      setSaving(true)
      setLocalError('')
      try {
      await api.patch(`/api/v1/leads/${lead.id}`, body)
      await onChanged(message)
      await loadCalls(lead.id)
      if (closeDrawer) onClose()
      else setAction(null)
      } catch (requestError) {
        setLocalError(requestError instanceof ApiError ? requestError.message : 'Could not update lead.')
      } finally {
        setSaving(false)
      }
    },
    [lead, loadCalls, onChanged, onClose],
  )

  async function saveField(body: Record<string, unknown>) {
    if (!lead || !canUpdate) return
    await patch(body, 'Lead updated.')
  }

  async function deleteLead() {
    if (!lead || !canDelete) return
    const name = lead.full_name
    setSaving(true)
    setLocalError('')
    try {
      await api.delete(`/api/v1/leads/${lead.id}`)
      setConfirmDeleteOpen(false)
      onClose()
      await onChanged(`Lead deleted · ${name}`)
    } catch (requestError) {
      setLocalError(requestError instanceof ApiError ? requestError.message : 'Could not delete lead.')
      setConfirmDeleteOpen(false)
    } finally {
      setSaving(false)
    }
  }

  async function submitAction(event: FormEvent) {
    event.preventDefault()
    if (!lead || !action) return

    if (action === 'noanswer') {
      const note = actionNote.trim()
      setSaving(true)
      setLocalError('')
      try {
        await api.post(`/api/v1/leads/${lead.id}/calls`, {
          outcome: 'no_answer',
          summary: note || null,
        })
        await api.patch(`/api/v1/leads/${lead.id}`, {
          next_followup_at: addDaysIso(lead.next_followup_at, 1),
        })
        setAction(null)
        setActionNote('')
        if (form) setForm({ ...form, call_summary: '' })
        await loadCalls(lead.id)
        await onChanged(`No answer · ${lead.full_name}`)
      } catch (requestError) {
        setLocalError(requestError instanceof ApiError ? requestError.message : 'Could not save this call.')
      } finally {
        setSaving(false)
      }
    }
  }

  function openEditCall(call: LeadCallItem) {
    if (!form) return
    setEditCall(call)
    setForm({ ...form, call_summary: call.summary ?? '' })
    setLocalError('')
    window.requestAnimationFrame(() => {
      thisCallFieldRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      thisCallFieldRef.current?.querySelector('textarea')?.focus()
    })
  }

  async function confirmDeleteCall() {
    if (!lead || !deleteCallTarget || !canUpdate) return
    setSaving(true)
    setLocalError('')
    try {
      await api.delete(`/api/v1/leads/${lead.id}/calls/${deleteCallTarget.id}`)
      setDeleteCallTarget(null)
      await loadCalls(lead.id)
      await onChanged(`Call deleted · ${lead.full_name}`)
    } catch (requestError) {
      setLocalError(requestError instanceof ApiError ? requestError.message : 'Could not delete this call.')
      setDeleteCallTarget(null)
    } finally {
      setSaving(false)
    }
  }

  async function saveThisCall() {
    if (!lead || !form || !canUpdate) return
    const summary = form.call_summary.trim()
    if (!summary) {
      setLocalError('Write what was said on this call.')
      return
    }
    let reminderIso: string | null = null
    if (customDueDate.trim()) {
      reminderIso = dateInputToIsoNoon(customDueDate)
      if (!reminderIso) {
        setLocalError('Pick a valid reminder date.')
        return
      }
    }
    setSaving(true)
    setLocalError('')
    try {
      if (editCall) {
        const outcome = editCall.outcome === 'no_answer' ? 'no_answer' : 'connected'
        await api.patch(`/api/v1/leads/${lead.id}/calls/${editCall.id}`, {
          outcome,
          summary,
        })
      } else {
        await api.post(`/api/v1/leads/${lead.id}/calls`, { outcome: 'connected', summary })
      }
      if (reminderIso) {
        await api.patch(`/api/v1/leads/${lead.id}`, {
          plan_step: CUSTOM_STEP,
          next_followup_at: reminderIso,
        })
      }
      setEditCall(null)
      setForm({ ...form, call_summary: '' })
      await loadCalls(lead.id)
      await onChanged(
        editCall
          ? reminderIso
            ? `Call updated · reminder scheduled · ${lead.full_name}`
            : `Call updated · ${lead.full_name}`
          : reminderIso
            ? `Connected · reminder scheduled · ${lead.full_name}`
            : `Connected · ${lead.full_name}`,
      )
    } catch (requestError) {
      setLocalError(
        requestError instanceof ApiError
          ? requestError.message
          : editCall
            ? 'Could not update this call.'
            : 'Could not save this call.',
      )
    } finally {
      setSaving(false)
    }
  }

  const actionTitle = action === 'noanswer' ? 'No answer' : ''

  return (
    <>
      <Drawer
        anchor={phone ? 'bottom' : 'right'}
        open={open}
        onClose={(_event, reason) => {
          if (reason === 'backdropClick' || reason === 'escapeKeyDown') return
          onClose()
        }}
        PaperProps={{
          sx: {
            width: { xs: '100%', sm: 520 },
            maxWidth: '100%',
            height: { xs: 'auto', sm: '100%' },
            maxHeight: { xs: '92vh', sm: '100%' },
            borderTopLeftRadius: { xs: 16, sm: 0 },
            borderTopRightRadius: { xs: 16, sm: 0 },
            p: 0,
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
            boxShadow: '-12px 0 30px rgba(15,23,42,.12)',
          },
        }}
      >
        {lead && form ? (
          <>
            <Box
              sx={{
                flexShrink: 0,
                px: 2.25,
                pt: 2.25,
                pb: 1.5,
                bgcolor: 'background.paper',
                borderBottom: '1px solid',
                borderColor: 'divider',
                zIndex: 1,
              }}
            >
              <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                <Typography variant="h6" fontWeight={700}>
                  {lead.lead_number}
                </Typography>
                <Chip
                  size="small"
                  label={STATUS_LABEL[lead.status] ?? lead.status}
                  sx={{ bgcolor: statusTone.bg, color: statusTone.color, fontWeight: 700 }}
                />
                <Box sx={{ flex: 1 }} />
                <Button color="error" onClick={onClose}>
                  Close
                </Button>
              </Stack>
              <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
                {lead.project_name || 'Project'} · project cannot be changed
              </Typography>
            </Box>

            <Stack
              spacing={2}
              sx={{
                flex: '1 1 auto',
                minHeight: 0,
                overflowY: 'auto',
                px: 2.25,
                pt: 2,
                pb: 2.25,
              }}
            >
            {localError ? (
              <Typography color="error" variant="body2">
                {localError}
              </Typography>
            ) : null}

            <Box
              sx={{
                display: 'grid',
                gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' },
                gap: 1.25,
              }}
            >
              <TextField
                label="Contact Person Name"
                value={form.full_name}
                disabled={!canUpdate || saving}
                onChange={(event) => setForm({ ...form, full_name: event.target.value })}
                onBlur={() => {
                  if (form.full_name.trim() && form.full_name !== lead.full_name) {
                    void saveField({ full_name: form.full_name.trim() })
                  }
                }}
              />
              <TextField
                label="Mobile Number"
                value={form.mobile}
                disabled={!canUpdate || saving}
                onChange={(event) => setForm({ ...form, mobile: event.target.value })}
                onBlur={() => {
                  if (form.mobile.trim() && form.mobile !== lead.mobile) {
                    void saveField({ mobile: form.mobile.trim() })
                  }
                }}
              />
              <TextField
                label="Enquiry Date"
                type="date"
                value={form.enquiry_date}
                disabled
                InputLabelProps={{ shrink: true }}
              />
              <TextField
                label="Location"
                value={form.city}
                disabled={!canUpdate || saving}
                onChange={(event) => setForm({ ...form, city: event.target.value })}
                onBlur={() => {
                  if (form.city !== (lead.city ?? '')) {
                    void saveField({ city: form.city.trim() || null })
                  }
                }}
              />
              <TextField
                label="Email"
                value={form.email}
                disabled={!canUpdate || saving}
                onChange={(event) => setForm({ ...form, email: event.target.value })}
                onBlur={() => {
                  if (form.email !== (lead.email ?? '')) {
                    void saveField({ email: form.email.trim() || null })
                  }
                }}
              />
              <TextField
                label="Requirement"
                value={form.requirement}
                disabled={!canUpdate || saving}
                onChange={(event) => setForm({ ...form, requirement: event.target.value })}
                onBlur={() => {
                  if (form.requirement !== (lead.requirement ?? '')) {
                    void saveField({ requirement: form.requirement.trim() || null })
                  }
                }}
              />
              <Box ref={thisCallFieldRef} sx={{ gridColumn: '1 / -1' }}>
                <TextField
                  label="This call"
                  value={form.call_summary}
                  disabled={!canUpdate || saving}
                  multiline
                  minRows={3}
                  fullWidth
                  placeholder="What was said on this call"
                  helperText="Each save keeps a separate summary. Optionally set a reminder date below — both save together."
                  onChange={(event) => setForm({ ...form, call_summary: event.target.value })}
                />
                {canUpdate ? (
                  <Stack spacing={1.25} sx={{ mt: 1.25 }}>
                    <TextField
                      label="Schedule reminder"
                      type="date"
                      size="small"
                      value={customDueDate}
                      disabled={saving}
                      InputLabelProps={{ shrink: true }}
                      sx={{ maxWidth: 220 }}
                      helperText={
                        customDueDate
                          ? 'This date is saved with the call.'
                          : 'Optional. Leave empty to save the comment only.'
                      }
                      onChange={(event) => setCustomDueDate(event.target.value)}
                    />
                    <Box>
                      <Button
                        variant="contained"
                        size="small"
                        disabled={saving || !form.call_summary.trim()}
                        onClick={() => void saveThisCall()}
                      >
                        {editCall ? 'Update' : 'Save this call'}
                      </Button>
                    </Box>
                  </Stack>
                ) : null}
              </Box>
              <TextField
                select
                label="Lead Source"
                value={form.lead_source}
                disabled={!canUpdate || saving}
                onChange={(event) => {
                  const lead_source = event.target.value
                  setForm({ ...form, lead_source })
                  void saveField({ lead_source: lead_source || null })
                }}
              >
                <MenuItem value="">—</MenuItem>
                {form.lead_source && !(LEAD_SOURCES as readonly string[]).includes(form.lead_source) ? (
                  <MenuItem value={form.lead_source}>{form.lead_source}</MenuItem>
                ) : null}
                {LEAD_SOURCES.map((source) => (
                  <MenuItem key={source} value={source}>
                    {source}
                  </MenuItem>
                ))}
              </TextField>
              <TextField
                select
                label="Priority"
                value={form.priority}
                disabled={!canUpdate || saving}
                onChange={(event) => {
                  const priority = event.target.value as LeadPriority
                  setForm({ ...form, priority })
                  void saveField({ priority })
                }}
              >
                <MenuItem value="high">{PRIORITY_LABEL.high}</MenuItem>
                <MenuItem value="medium">{PRIORITY_LABEL.medium}</MenuItem>
                <MenuItem value="low">{PRIORITY_LABEL.low}</MenuItem>
              </TextField>
              <TextField
                select
                label="Status"
                value={form.status}
                disabled={!canUpdate || saving || closed}
                onChange={(event) => {
                  const status = event.target.value as LeadStatus
                  setForm({ ...form, status })
                  void saveField({ status })
                }}
              >
                {LEAD_STATUSES.map((status) => (
                  <MenuItem key={status} value={status}>
                    {STATUS_LABEL[status] ?? status}
                  </MenuItem>
                ))}
              </TextField>
              {canAssign ? (
                <TextField
                  select
                  label="Owner"
                  value={form.owner_id}
                  disabled={!canUpdate || saving || owners.length === 0}
                  onChange={(event) => {
                    const owner_id = event.target.value
                    setForm({ ...form, owner_id })
                    if (owner_id && owner_id !== lead.owner_id) {
                      void saveField({ owner_id })
                    }
                  }}
                >
                  {owners.some((owner) => owner.id === form.owner_id) ? null : (
                    <MenuItem value={form.owner_id}>Current owner</MenuItem>
                  )}
                  {owners.map((owner) => (
                    <MenuItem key={owner.id} value={owner.id}>
                      {owner.full_name}
                    </MenuItem>
                  ))}
                </TextField>
              ) : null}
              {/* Hidden for now: Selling point / Interested product / Student strength / No of branch */}
              {fields
                .filter((field) => !isDuplicateBuiltinLeadField(field.label, field.key))
                .map((field) => {
                const value = form.extra_values[field.key] ?? ''
                if (OPTION_TYPES.has(field.field_type)) {
                  return (
                    <TextField
                      key={field.id}
                      select
                      label={field.label}
                      value={value}
                      disabled={!canUpdate || saving}
                      onChange={(event) => {
                        const next = event.target.value
                        const extra_values = { ...form.extra_values, [field.key]: next }
                        setForm({ ...form, extra_values })
                        void saveField({
                          extra_values: { ...(lead.extra_values ?? {}), [field.key]: next || null },
                        })
                      }}
                    >
                      <MenuItem value="">—</MenuItem>
                      {(field.options ?? []).map((option) => (
                        <MenuItem key={option} value={option}>
                          {option}
                        </MenuItem>
                      ))}
                    </TextField>
                  )
                }
                return (
                  <TextField
                    key={field.id}
                    label={field.label}
                    type={field.field_type === 'date' ? 'date' : field.field_type === 'number' ? 'number' : 'text'}
                    value={value}
                    disabled={!canUpdate || saving}
                    InputLabelProps={field.field_type === 'date' ? { shrink: true } : undefined}
                    onChange={(event) =>
                      setForm({
                        ...form,
                        extra_values: { ...form.extra_values, [field.key]: event.target.value },
                      })
                    }
                    onBlur={() => {
                      const next = form.extra_values[field.key] ?? ''
                      const prev = String(lead.extra_values?.[field.key] ?? '')
                      if (next !== prev) {
                        void saveField({
                          extra_values: { ...(lead.extra_values ?? {}), [field.key]: next || null },
                        })
                      }
                    }}
                  />
                )
              })}
            </Box>

            {/* Reminder status — schedule a new date with Save this call above */}
            {canUpdate ? (
              <Box>
                <Typography fontWeight={700} sx={{ mb: 1 }}>
                  Reminder
                </Typography>
                {lead.next_followup_at ? (
                  <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                    <Typography variant="body2" color="text.secondary">
                      Current due {isoToDateInput(lead.next_followup_at)}
                    </Typography>
                    <Button
                      size="small"
                      color="error"
                      disabled={saving}
                      onClick={() => setConfirmClearOpen(true)}
                      sx={{ minHeight: 24, px: 0.75, fontSize: 12 }}
                    >
                      Remove reminder
                    </Button>
                  </Stack>
                ) : (
                  <Typography variant="body2" color="text.secondary">
                    No reminder set. Pick a date under This call, then Save this call.
                  </Typography>
                )}
              </Box>
            ) : null}

            {canUpdate || canDelete ? (
              <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap">
                {canUpdate && lead.next_followup_at ? (
                  <>
                    <Button
                      disabled={saving}
                      onClick={() => {
                        setAction('noanswer')
                        setActionNote('')
                        setLocalError('')
                      }}
                    >
                      No answer
                    </Button>
                    <Button
                      disabled={saving}
                      onClick={() => {
                        void patch(
                          { next_followup_at: addDaysIso(lead.next_followup_at, 1) },
                          `Snoozed · ${lead.full_name}`,
                        )
                      }}
                    >
                      Snooze to tomorrow
                    </Button>
                  </>
                ) : null}
                {canUpdate && !closed ? (
                  <Button
                    disabled={saving}
                    color="error"
                    onClick={() => void patch({ status: 'lost', next_followup_at: null }, `Marked lost · ${lead.full_name}`)}
                  >
                    Mark Lost
                  </Button>
                ) : null}
                {canUpdate && closed ? (
                  <Button
                    variant="contained"
                    disabled={saving}
                    onClick={() =>
                      void patch(
                        {
                          status: 'contacted',
                          plan_step: plan[0]?.label || 'Day 1',
                          next_followup_at: addDaysIso(null, gapForStep(plan, plan[0]?.label || 'Day 1')),
                        },
                        `Reopened · ${lead.full_name}`,
                      )
                    }
                  >
                    Reopen lead
                  </Button>
                ) : null}
                {canDelete ? (
                  <DeleteIconButton
                    onClick={() => setConfirmDeleteOpen(true)}
                    disabled={saving}
                    tooltip="Delete lead"
                  />
                ) : null}
              </Stack>
            ) : null}

            <Box>
              <Typography fontWeight={700} sx={{ mb: 1 }}>
                Call history
              </Typography>
              {(() => {
                const logged = new Set(calls.map((call) => (call.summary || '').trim()).filter(Boolean))
                const pendingNotes = extraHistoryNotes(lead, fields).filter((note) => !logged.has(note))
                if (calls.length === 0 && pendingNotes.length === 0) {
                  return (
                    <Typography variant="body2" color="text.secondary">
                      No calls logged yet.
                    </Typography>
                  )
                }
                return (
                  <Box component="ul" sx={{ m: 0, p: 0, listStyle: 'none' }}>
                    {calls.map((call, callIndex) => {
                      const lines = structuredHistory(call.summary || '')
                      // Only the two newest calls can be edited or deleted.
                      const actions =
                        canUpdate && callIndex < 2 ? (
                        <Stack direction="row" spacing={0.25} sx={{ flexShrink: 0 }}>
                          <Tooltip title="Edit call">
                            <span>
                              <IconButton
                                size="small"
                                disabled={saving}
                                aria-label="Edit call"
                                onClick={() => openEditCall(call)}
                                sx={{
                                  width: 30,
                                  height: 30,
                                  borderRadius: '8px',
                                  color: 'text.secondary',
                                  '&:hover': { bgcolor: '#eef2f7', color: 'text.primary' },
                                }}
                              >
                                <EditOutlinedIcon sx={{ fontSize: 18 }} />
                              </IconButton>
                            </span>
                          </Tooltip>
                          <DeleteIconButton
                            onClick={() => setDeleteCallTarget(call)}
                            disabled={saving}
                            tooltip="Delete call"
                          />
                        </Stack>
                      ) : null
                      if (lines) {
                        return (
                          <Box component="li" key={call.id} sx={historyRowSx}>
                            <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start' }}>
                              <Box sx={{ flex: 1, minWidth: 0 }}>
                                {lines.map((line, index) => (
                                  <Box key={`${call.id}-${index}`} sx={{ mb: index < lines.length - 1 ? 0.75 : 0 }}>
                                    <Typography variant="body2" fontWeight={700}>
                                      {line.title}
                                      <Box component="span" sx={{ color: 'text.secondary', fontWeight: 500 }}>
                                        {' '}
                                        · {importedHistoryDate(line.title, lead) || formatActivityAt(call.created_at)}
                                      </Box>
                                    </Typography>
                                    <Typography variant="body2">{line.message}</Typography>
                                  </Box>
                                ))}
                              </Box>
                              {actions}
                            </Stack>
                          </Box>
                        )
                      }
                      return (
                        <Box component="li" key={call.id} sx={historyRowSx}>
                          <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start' }}>
                            <Box sx={{ flex: 1, minWidth: 0 }}>
                              <Typography variant="body2" fontWeight={700}>
                                {call.outcome === 'connected' ? 'Connected' : 'No answer'}
                                <Box component="span" sx={{ color: 'text.secondary', fontWeight: 500 }}>
                                  {' '}
                                  · {call.user_name} · {formatActivityAt(call.created_at)}
                                </Box>
                              </Typography>
                              {call.summary ? (
                                <Typography variant="body2" sx={{ whiteSpace: 'pre-line' }}>
                                  {call.summary}
                                </Typography>
                              ) : null}
                            </Box>
                            {actions}
                          </Stack>
                        </Box>
                      )
                    })}
                    {pendingNotes.flatMap((note) =>
                      historyLines(note).map((line, index) => (
                        <Box component="li" key={`imported-${index}-${line.title}`} sx={historyRowSx}>
                          <Typography variant="body2" fontWeight={700}>
                            {line.title}
                            <Box component="span" sx={{ color: 'text.secondary', fontWeight: 500 }}>
                              {' '}
                              · {importedHistoryDate(line.title, lead) || 'Imported note'}
                            </Box>
                          </Typography>
                          <Typography variant="body2">{line.message}</Typography>
                        </Box>
                      )),
                    )}
                  </Box>
                )
              })()}
            </Box>
          </Stack>
          </>
        ) : null}
      </Drawer>

      <Dialog
        open={Boolean(action)}
        onClose={(_event, reason) => {
          if (reason === 'backdropClick' || reason === 'escapeKeyDown') return
          if (!saving) setAction(null)
        }}
        disableEscapeKeyDown
        fullWidth
        maxWidth="xs"
      >
        <Box component="form" onSubmit={(event) => void submitAction(event)}>
          <DialogTitle>
            {actionTitle}
            {lead ? ` · ${lead.full_name}` : ''}
          </DialogTitle>
          <DialogContent>
            {action === 'noanswer' ? (
              <TextField
                label="One-line note"
                value={actionNote}
                fullWidth
                multiline
                minRows={2}
                autoFocus
                sx={{ mt: 1 }}
                onChange={(event) => setActionNote(event.target.value)}
              />
            ) : null}
            {localError ? (
              <Typography color="error" variant="body2" sx={{ mt: 1 }}>
                {localError}
              </Typography>
            ) : null}
          </DialogContent>
          <DialogActions>
            <Button disabled={saving} onClick={() => setAction(null)}>
              Cancel
            </Button>
            <Button type="submit" variant="contained" disabled={saving}>
              Save
            </Button>
          </DialogActions>
        </Box>
      </Dialog>

      <ConfirmDialog
        open={confirmDeleteOpen}
        title={lead ? `Delete ${lead.full_name}?` : 'Delete lead?'}
        description="Remove this lead from the project?"
        confirmLabel="Delete"
        loading={saving}
        onCancel={() => setConfirmDeleteOpen(false)}
        onConfirm={() => void deleteLead()}
      />

      <ConfirmDialog
        open={confirmClearOpen}
        title="Remove this reminder?"
        description="Clear the next follow-up date for this lead?"
        confirmLabel="Remove"
        loading={saving}
        onCancel={() => setConfirmClearOpen(false)}
        onConfirm={() => {
          setConfirmClearOpen(false)
          if (lead) void patch({ next_followup_at: null }, `Reminder removed · ${lead.full_name}`)
        }}
      />

      <ConfirmDialog
        open={Boolean(deleteCallTarget)}
        title="Delete this call?"
        description="Remove this entry from call history?"
        confirmLabel="Delete"
        loading={saving}
        onCancel={() => setDeleteCallTarget(null)}
        onConfirm={() => void confirmDeleteCall()}
      />
    </>
  )
}
