'use client'

import { Fragment, useRef, useState, type FormEvent } from 'react'
import Link from 'next/link'
import { Plus, RefreshCw, Search } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { PageContainer } from '@/features/dashboard/components/PageContainer'
import { basePath } from '@/features/dashboard/lib/config'
import { OperatorActionDialog, type OperatorActionField } from '@/features/platform/components/OperatorActionDialog'
import { Attention, Code, DeskHeader, DeskSection, DeskTable, Figure, Notice, Panel, Pill, Segmented, Status, Td, Th, Tr, Track, type DeskTone } from '@/features/platform/components/desk'
import { dayKey, formatPhone } from '@/features/platform/lib/format'
import {
  type TestDrive,
  type DeskData,
  type QueueFilter,
  completeTestDrive,
  getTestDriveVehicles,
  getTestDrives,
  markTestDriveNoShow,
  cancelTestDrive,
  scheduleTestDrive,
  verifyTestDriveLicense,
} from '../actions'

const EMPTY_SCHEDULE = { customerName: '', customerPhone: '', customerEmail: '', scheduledAt: '', vehicleId: '' }

type VehicleLookup = 'loading' | 'failed' | 'loaded'

function scheduleFields(vehicles: Array<{ value: string; label: string }>, lookup: VehicleLookup): OperatorActionField[] {
  // An empty list only means no stock once the lookup has succeeded.
  const placeholder = lookup === 'loading' ? 'Loading vehicles…' : lookup === 'failed' ? 'Vehicles not loaded' : vehicles.length ? 'Select vehicle' : 'No available vehicles'
  return [
    { name: 'customerName', label: 'Customer name', maxLength: 200 },
    { name: 'customerPhone', label: 'Phone', maxLength: 50, placeholder: '(202) 555-0147' },
    { name: 'customerEmail', label: 'Email', type: 'email', maxLength: 320 },
    { name: 'scheduledAt', label: 'Date and time', type: 'datetime-local', description: 'Dealership time' },
    { name: 'vehicleId', label: 'Vehicle', type: 'select', options: vehicles, placeholder },
  ]
}

function formatDateTime(value: string | null | undefined, timeZone: string) {
  if (!value) return 'Unscheduled'
  return new Date(value).toLocaleString('en-US', {
    timeZone,
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

function formatCurrency(value: number) {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(value)
}

function leadName(testDrive: TestDrive) {
  if (!testDrive.lead) return 'Walk-in guest'
  return [testDrive.lead.firstName, testDrive.lead.lastName].filter(Boolean).join(' ') || 'Unnamed lead'
}

function vehicleName(testDrive: TestDrive) {
  if (!testDrive.vehicle) return 'No vehicle chosen'
  return [testDrive.vehicle.year, testDrive.vehicle.make, testDrive.vehicle.model].filter(Boolean).join(' ')
}

function isToday(value: string | null | undefined, timeZone: string, asOf: number) {
  if (!value) return false
  return dayKey(value, timeZone) === dayKey(asOf, timeZone)
}

function isUpcoming(value: string | null | undefined, asOf = Date.now()) {
  if (!value) return false
  return new Date(value).getTime() >= asOf
}

function isOpen(testDrive: TestDrive) {
  return !testDrive.completed && !testDrive.noShow && !testDrive.cancelledAt
}

/** Open drives whose scheduled time has passed; they stay here until completed or marked no-show. */
function isPastDue(testDrive: TestDrive, asOf = Date.now()) {
  return isOpen(testDrive) && Boolean(testDrive.scheduledTime) && !isUpcoming(testDrive.scheduledTime, asOf)
}

function formatTime(value: string | null | undefined, timeZone: string) {
  if (!value) return '--:--'
  return new Date(value).toLocaleTimeString('en-US', { timeZone, hour: 'numeric', minute: '2-digit' })
}

/** Time since a past moment as a short figure: "35m", "4h", "3d". */
function formatElapsedSince(value: string, nowMs: number) {
  const minutes = Math.max(0, Math.floor((nowMs - new Date(value).getTime()) / 60_000))
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  return hours < 48 ? `${hours}h` : `${Math.floor(hours / 24)}d`
}

function formatDay(value: string | null | undefined, timeZone: string, asOf: number) {
  if (!value) return 'Unscheduled'
  if (isToday(value, timeZone, asOf)) return 'Today'
  return new Date(value).toLocaleDateString('en-US', { timeZone, weekday: 'short', month: 'short', day: 'numeric' })
}

function driveState(testDrive: TestDrive, asOf: number): { tone: DeskTone; label: string } {
  if (testDrive.cancelledAt) return { tone: 'idle', label: 'Cancelled' }
  if (testDrive.noShow) return { tone: 'idle', label: 'No-show' }
  if (testDrive.completed) return { tone: 'ok', label: 'Completed' }
  if (isPastDue(testDrive, asOf)) return { tone: 'bad', label: 'Past due' }
  if (!testDrive.driverLicenseVerified) return { tone: 'warn', label: 'Upcoming' }
  return { tone: 'info', label: 'Upcoming' }
}

const interestLabels: Record<string, string> = {
  'not-interested': 'Not interested',
  maybe: 'Maybe',
  'very-interested': 'Very interested',
}

type Selection = { filter: QueueFilter; search: string; sort: string; page: number; deckPage: number }
const initialSelection: Selection = { filter: 'upcoming', search: '', sort: 'scheduled', page: 0, deckPage: 0 }

export function TestDriveDeskPageClient({ initial, initialError }: { initial: DeskData | null; initialError: string | null }) {
  const [desk, setDesk] = useState(initial)
  const [selection, setSelection] = useState(initialSelection)
  const current = useRef(initialSelection)
  const generation = useRef(0)
  const { filter, search, sort: sortOrder, page, deckPage } = selection
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(initialError)
  const [updatingId, setUpdatingId] = useState<string | null>(null)
  const updatePending = useRef(false)
  // Keep edits by ID across pages. Untouched values always come from the latest row.
  const [feedbackDrafts, setFeedbackDrafts] = useState<Record<string, string>>({})
  const [interestDrafts, setInterestDrafts] = useState<Record<string, string>>({})
  const [schedule, setSchedule] = useState<{ values: Record<string, string>; idempotencyKey: string } | null>(null)
  const [scheduleError, setScheduleError] = useState<string | null>(null)
  const [scheduleBusy, setScheduleBusy] = useState(false)
  const [vehicleOptions, setVehicleOptions] = useState<Array<{ value: string; label: string }>>([])
  const [vehicleLookup, setVehicleLookup] = useState<VehicleLookup>('loading')
  const [notice, setNotice] = useState<string | null>(null)
  const [noShowTarget, setNoShowTarget] = useState<TestDrive | null>(null)
  const [cancelTarget, setCancelTarget] = useState<TestDrive | null>(null)
  const [cancelError, setCancelError] = useState<string | null>(null)
  const [noShowError, setNoShowError] = useState<string | null>(null)
  const [expandedKey, setExpandedKey] = useState<string | null>(null)

  const vehicleRequest = useRef(0)
  const submittingSchedule = useRef(false)
  const openSchedule = async () => {
    if (submittingSchedule.current) return
    setNotice(null)
    const request = ++vehicleRequest.current
    setVehicleOptions([])
    setVehicleLookup('loading')
    setScheduleError(null)
    setSchedule({ values: { ...EMPTY_SCHEDULE }, idempotencyKey: `desk-test-drive:${crypto.randomUUID()}` })
    let response
    try {
      response = await getTestDriveVehicles()
    } catch {
      if (request !== vehicleRequest.current) return
      setVehicleLookup('failed')
      setScheduleError('Could not load vehicles. Close and reopen to retry.')
      return
    }
    if (request !== vehicleRequest.current) return
    if (response.success && response.data) {
      const options = response.data.vehicles.map(vehicle => ({
        value: vehicle.id,
        label: [[vehicle.year, vehicle.make, vehicle.model].filter(Boolean).join(' ') || 'Vehicle', vehicle.stockNumber ? `#${vehicle.stockNumber}` : null].filter(Boolean).join(' · '),
      }))
      setVehicleOptions(options)
      setVehicleLookup('loaded')
      if (!options.length) setScheduleError('No available vehicles')
    } else {
      setVehicleLookup('failed')
      setScheduleError(response.error || 'Unable to load vehicles')
    }
  }

  const submitSchedule = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!schedule || submittingSchedule.current) return
    const values = schedule.values
    const match = (values.scheduledAt || '').match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/)
    if (!match) { setScheduleError('Date and time are required'); return }
    if (!values.vehicleId) { setScheduleError('Vehicle is required'); return }
    submittingSchedule.current = true
    setScheduleBusy(true)
    setScheduleError(null)
    try {
      const response = await scheduleTestDrive({
        customerName: values.customerName.trim(),
        customerEmail: values.customerEmail.trim(),
        customerPhone: values.customerPhone.trim(),
        preferredDate: match[1],
        preferredTime: match[2],
        vehicleId: values.vehicleId,
        idempotencyKey: schedule.idempotencyKey,
      })
      if (!response.success) {
        setScheduleError(response.error || 'Unable to schedule test drive')
        return
      }
    } catch {
      setScheduleError('Booking unconfirmed. Check with the dealership before submitting again.')
      return
    } finally {
      submittingSchedule.current = false
      setScheduleBusy(false)
    }
    setSchedule(null)
    setNotice('Test drive scheduled')
    await loadTestDrives()
  }

  const loadTestDrives = () => requestPage({ ...current.current, page: 0, deckPage: 0 })

  async function requestPage(next: Selection, asOf?: number) {
    const token = ++generation.current
    current.current = next
    setSelection(next)
    setLoading(true)
    setError(null)
    try {
      const response = await getTestDrives({ ...next, asOf })
      if (token !== generation.current) return
      if (!response.success) {
        setError(response.error || 'Unable to load test drives.')
        return
      }
      setDesk(response.data)
    } catch {
      if (token === generation.current) setError('Unable to load test drives.')
    } finally {
      if (token === generation.current) setLoading(false)
    }
  }

  function changeQueue(change: Partial<Selection>) {
    void requestPage({ ...current.current, ...change, page: 0, deckPage: 0 })
  }

  // The desk has one busy indicator and one confirmation dialog at a time.
  async function runUpdate(id: string, update: () => Promise<void>) {
    if (updatePending.current) return
    updatePending.current = true
    setUpdatingId(id)
    try {
      await update()
    } catch {
      // A lost reply is not a failed write. Reconcile with a read, never replay it.
      generation.current++
      setLoading(false)
      setNoShowTarget(null)
      setCancelTarget(null)
      setError('Test drive update unconfirmed. Retry to reload the list and check the outcome before submitting again.')
    } finally {
      updatePending.current = false
      setUpdatingId(null)
    }
  }

  const verifyLicense = (testDrive: TestDrive) => runUpdate(testDrive.id, async () => {
    const response = await verifyTestDriveLicense(testDrive.id)
    if (!response.success) alert(`Unable to verify license: ${response.error}`)
    await loadTestDrives()
  })

  const completeDrive = (testDrive: TestDrive) => runUpdate(testDrive.id, async () => {
    const updateDrive = await completeTestDrive({
      id: testDrive.id,
      interestedLevel: interestDrafts[testDrive.id] ?? testDrive.interestedLevel ?? 'maybe',
      feedback: feedbackDrafts[testDrive.id] ?? testDrive.feedback ?? '',
    })
    if (!updateDrive.success) {
      alert(`Unable to complete test drive: ${updateDrive.error}`)
      return
    }
    setExpandedKey(null)
    await loadTestDrives()
  })

  const markNoShow = async () => {
    const testDrive = noShowTarget
    if (!testDrive) return
    return runUpdate(testDrive.id, async () => {
      setNoShowError(null)
      const response = await markTestDriveNoShow(testDrive.id)
      if (!response.success) {
        setNoShowError(response.error || 'Unable to mark no-show.')
        return
      }
      setNoShowTarget(null)
      await loadTestDrives()
    })
  }

  const confirmCancel = async () => {
    const testDrive = cancelTarget
    if (!testDrive) return
    return runUpdate(testDrive.id, async () => {
      setCancelError(null)
      const response = await cancelTestDrive(testDrive.id)
      if (!response.success) {
        setCancelError(response.error || 'Unable to cancel this test drive.')
        return
      }
      setCancelTarget(null)
      await loadTestDrives()
    })
  }

  const isFiltered = Boolean(search.trim()) || filter !== 'all'
  const resetFilters = () => changeQueue({ search: '', filter: 'all' })
  const counts = error || loading ? null : desk
  const filteredTestDrives = desk?.testDrives ?? []
  const onDeck = desk?.deck ?? []
  // This section lists open drives only, while the Today count includes closed ones.
  const deckEmpty = desk?.deckCount ? 'No open drives on this page' : counts?.today ? 'No open drives left today' : 'No drives today'
  const timeZone = desk?.timeZone ?? 'UTC'
  // Rows, counts and paging share the server snapshot. Action eligibility still uses the live clock.
  const snapshot = desk?.asOf ?? Date.now()

  function pager(key: 'page' | 'deckPage', index: number, total: number) {
    if (!desk || error || loading || (!index && total <= desk.pageSize)) return null
    const asOf = desk.asOf
    return (
      <Track>
        <Pill size="sm" disabled={!index} onClick={() => requestPage({ ...selection, [key]: index - 1 }, asOf)}>Previous</Pill>
        <span className="px-2 text-sm tabular-nums">Page {index + 1}</span>
        <Pill size="sm" disabled={(index + 1) * desk.pageSize >= total} onClick={() => requestPage({ ...selection, [key]: index + 1 }, asOf)}>Next</Pill>
      </Track>
    )
  }

  const breadcrumbs = [
    { type: 'link' as const, label: 'Dashboard', href: basePath },
    { type: 'page' as const, label: 'Platform' },
    { type: 'page' as const, label: 'Test Drives' },
  ]

  const header = (
    <DeskHeader
      title="Test drives"
      tone={error ? 'bad' : !counts ? 'idle' : counts.pastDue > 0 ? 'warn' : counts.today > 0 ? 'info' : 'idle'}
      status={error ? 'Unavailable' : !counts ? 'Loading' : counts.pastDue > 0 ? `${counts.pastDue} past due` : `${counts.today} today`}
      meta={error ? 'Test drive counts unavailable' : !counts ? 'Loading test drives…' : `${counts.today} today · ${counts.upcoming} upcoming · ${counts.pastDue} past due${counts.asOf ? ` · As of ${formatDateTime(new Date(snapshot).toISOString(), timeZone)} dealership time` : ''}`}
      actions={
        <>
          <Pill variant="plain" className="max-md:h-10" onClick={loadTestDrives} disabled={loading}>
            <RefreshCw className={loading ? 'animate-spin' : undefined} />
            Refresh
          </Pill>
          <Pill variant="primary" className="max-md:h-10" onClick={openSchedule}>
            <Plus />
            Schedule test drive
          </Pill>
        </>
      }
    />
  )

  const customerCell = (testDrive: TestDrive) => (
    testDrive.lead ? (
      <Link href={`${basePath}/platform/crm/${testDrive.lead.id}`} className="font-medium text-foreground hover:underline">
        {leadName(testDrive)}
      </Link>
    ) : <span className="font-medium text-foreground">{leadName(testDrive)}</span>
  )

  const vehicleCell = (testDrive: TestDrive) => (
    testDrive.vehicle ? (
      <Link href={`/inventory/${testDrive.vehicle.id}`} className="text-foreground hover:underline">{vehicleName(testDrive)}</Link>
    ) : <span className="text-muted-foreground">{vehicleName(testDrive)}</span>
  )

  const licenseStatus = (testDrive: TestDrive) => (
    testDrive.driverLicenseVerified
      ? <Status tone="ok">License verified</Status>
      : <Status tone="warn">License needs check</Status>
  )

  const driveActions = (testDrive: TestDrive, section: string, align: 'start' | 'end' = 'end') => {
    if (!isOpen(testDrive)) return null
    const busy = updatingId !== null
    const key = `${section}:${testDrive.id}`
    // Every row repeats these actions, so each button's name says which drive it acts on. Contact details stay out of it.
    const stock = testDrive.vehicle?.stockNumber ? ` #${testDrive.vehicle.stockNumber}` : ''
    const subject = `${leadName(testDrive)}, ${vehicleName(testDrive)}${stock}, ${formatDateTime(testDrive.scheduledTime, timeZone)}`
    return (
      <div className={`flex flex-wrap gap-2 ${align === 'end' ? 'justify-end' : 'justify-start'}`}>
        {isPastDue(testDrive) && (
          <Pill size="sm" className="h-10 md:h-7" aria-label={`No-show: ${subject}`} onClick={() => { setNoShowError(null); setNoShowTarget(testDrive) }} disabled={busy}>
            No-show
          </Pill>
        )}
        {!testDrive.driverLicenseVerified && (
          <Pill size="sm" className="h-10 md:h-7" aria-label={`Verify license: ${subject}`} onClick={() => verifyLicense(testDrive)} disabled={busy}>
            Verify license
          </Pill>
        )}
        <Pill
          size="sm"
          variant={testDrive.driverLicenseVerified ? 'primary' : 'raised'}
          className="h-10 md:h-7"
          aria-label={`Complete: ${subject}`}
          aria-expanded={expandedKey === key}
          aria-controls={`complete-${key}`}
          onClick={() => setExpandedKey(current => (current === key ? null : key))}
          disabled={busy || !testDrive.driverLicenseVerified}
          title={testDrive.driverLicenseVerified ? undefined : 'Verify the license first'}
        >
          Complete
        </Pill>
        {isUpcoming(testDrive.scheduledTime) && (
          <Pill size="sm" variant="plain" className="h-10 md:h-7" aria-label={`Cancel: ${subject}`} onClick={() => { setCancelError(null); setCancelTarget(testDrive) }} disabled={busy}>
            Cancel
          </Pill>
        )}
      </div>
    )
  }

  const completionRow = (testDrive: TestDrive, section: string, colSpan: number) => {
    const key = `${section}:${testDrive.id}`
    if (expandedKey !== key || !isOpen(testDrive)) return null
    const busy = updatingId !== null
    return (
      <tr id={`complete-${key}`} className="border-b bg-muted/30 last:border-b-0">
        <td colSpan={colSpan} className="px-4 py-3">
          <div className="grid min-w-0 gap-2 md:grid-cols-[12rem_minmax(0,1fr)_auto] md:items-start">
            <Select
              value={interestDrafts[testDrive.id] ?? testDrive.interestedLevel ?? 'maybe'}
              onValueChange={value => setInterestDrafts(prev => ({ ...prev, [testDrive.id]: value }))}
              disabled={busy}
            >
              <SelectTrigger className="h-10 rounded-[4px] text-[13px] md:h-9" aria-label={`Interest level for ${leadName(testDrive)}`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="not-interested">Not interested</SelectItem>
                <SelectItem value="maybe">Maybe</SelectItem>
                <SelectItem value="very-interested">Very interested</SelectItem>
              </SelectContent>
            </Select>
            <Textarea
              value={feedbackDrafts[testDrive.id] ?? testDrive.feedback ?? ''}
              onChange={event => setFeedbackDrafts(prev => ({ ...prev, [testDrive.id]: event.target.value }))}
              placeholder="Feedback"
              aria-label={`Feedback for ${leadName(testDrive)}`}
              disabled={busy}
              className="min-h-14 rounded-[4px] text-sm"
            />
            <div className="flex justify-end gap-2">
              <Pill variant="plain" className="h-10 md:h-8" disabled={busy} onClick={({ currentTarget }) => {
                // Both layouts render Complete. Return to the visible one before removing the focused row.
                if (currentTarget.ownerDocument.activeElement === currentTarget) {
                  const row = currentTarget.closest('tr')?.previousElementSibling
                  const buttons = row?.querySelectorAll<HTMLButtonElement>('button[aria-controls]') ?? []
                  Array.from(buttons).find(button =>
                    button.getAttribute('aria-controls') === `complete-${key}` && button.getClientRects().length
                  )?.focus()
                }
                setExpandedKey(null)
              }}>Cancel</Pill>
              <Pill
                variant="primary"
                className="h-10 md:h-8"
                onClick={() => completeDrive(testDrive)}
                disabled={busy || !testDrive.driverLicenseVerified}
              >
                {updatingId === testDrive.id ? 'Saving…' : 'Complete drive'}
              </Pill>
            </div>
          </div>
        </td>
      </tr>
    )
  }

  return (
    <PageContainer title="Test Drives" header={header} breadcrumbs={breadcrumbs}>
      <div className="min-w-0 max-w-full space-y-8 px-4 pb-24 md:px-6">
        {notice && (
          <Notice tone="ok">
            <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-2">
              <p className="min-w-0">{notice}</p>
              <Track>
                <Pill size="sm" variant="plain" onClick={() => setNotice(null)}>Dismiss</Pill>
              </Track>
            </div>
          </Notice>
        )}

        <DeskSection id="test-drives-today" title="Today and past due" count={counts?.deckCount}>
          {error ? (
            <Notice tone="bad">
              <p className="font-medium">Test drives unavailable</p>
              <p className="mt-0.5 text-muted-foreground">{error}</p>
              <Track className="mt-2">
                <Pill size="sm" onClick={loadTestDrives}>Retry</Pill>
              </Track>
            </Notice>
          ) : !counts ? null : onDeck.length === 0 ? (
            <p className="text-[13px] text-muted-foreground">{deckEmpty}</p>
          ) : (
            <DeskTable aria-label="Test drives today and past due">
              <thead>
                <tr>
                  <Th align="right" className="w-24">Time</Th>
                  <Th>Customer</Th>
                  <Th priority={2}>Vehicle</Th>
                  <Th priority={3}>License</Th>
                  <Th className="w-0 max-md:hidden"><span className="sr-only">Actions</span></Th>
                </tr>
              </thead>
              <tbody>
                {onDeck.map(testDrive => {
                  const pastDue = isPastDue(testDrive, snapshot)
                  return (
                    <Fragment key={testDrive.id}>
                      <Tr>
                        <Td align="right" className="whitespace-nowrap">
                          <Figure size="sm">{formatTime(testDrive.scheduledTime, timeZone)}</Figure>
                          {pastDue && testDrive.scheduledTime && (
                            <span className="mt-1 block"><Attention>{formatElapsedSince(testDrive.scheduledTime, snapshot)} past</Attention></span>
                          )}
                          {pastDue && !isToday(testDrive.scheduledTime, timeZone, snapshot) && (
                            <span className="block text-xs text-muted-foreground">{formatDay(testDrive.scheduledTime, timeZone, snapshot)}</span>
                          )}
                        </Td>
                        <Td className="min-w-0">
                          {customerCell(testDrive)}
                          <p className="break-words text-xs text-muted-foreground">
                            {pastDue ? 'Past due' : 'Today'}
                            {' · '}
                            {formatPhone(testDrive.lead?.phone) || testDrive.lead?.email || 'No contact'}
                            {testDrive.salesperson?.name ? ` · ${testDrive.salesperson.name}` : ''}
                          </p>
                          <p className="break-words text-xs md:hidden">{vehicleCell(testDrive)}</p>
                          <div className="mt-2 md:hidden">{driveActions(testDrive, 'today', 'start')}</div>
                          <p className="text-xs lg:hidden">{testDrive.driverLicenseVerified ? <span className="text-muted-foreground">License verified</span> : <span className="text-amber-700 dark:text-amber-300">License needs check</span>}</p>
                        </Td>
                        <Td priority={2} className="min-w-0">
                          {vehicleCell(testDrive)}
                          {testDrive.vehicle?.stockNumber && <p><Code>#{testDrive.vehicle.stockNumber}</Code></p>}
                        </Td>
                        <Td priority={3}>{licenseStatus(testDrive)}</Td>
                        <Td className="max-md:hidden">{driveActions(testDrive, 'today')}</Td>
                      </Tr>
                      {completionRow(testDrive, 'today', 5)}
                    </Fragment>
                  )
                })}
              </tbody>
            </DeskTable>
          )}
          {pager('deckPage', deckPage, desk?.deckCount ?? 0)}
        </DeskSection>

        <section aria-labelledby="test-drives-all" className="min-w-0 space-y-3">
          <h2 id="test-drives-all" className="text-[15px] font-semibold text-foreground">All test drives</h2>
          <Segmented<QueueFilter>
            label="Filter test drives"
            value={filter}
            onChange={filter => changeQueue({ filter })}
            className="max-md:[&_button]:h-10"
            options={[
              { value: 'today', label: 'Today', count: counts?.today },
              { value: 'upcoming', label: 'Upcoming', count: counts?.upcoming },
              { value: 'past-due', label: 'Past due', count: counts?.pastDue },
              { value: 'completed', label: 'Completed', count: counts?.completed },
              { value: 'no-show', label: 'No-show', count: counts?.noShow },
              { value: 'cancelled', label: 'Cancelled', count: counts?.cancelled },
              { value: 'all', label: 'All', count: counts?.all },
            ]}
          />
          <div className="flex min-w-0 items-center gap-2">
            <div className="relative min-w-0 flex-1 sm:max-w-sm">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                className="h-10 rounded-[4px] pl-9 text-[13px] sm:h-9"
                value={search}
                maxLength={120}
                onChange={event => changeQueue({ search: event.target.value })}
                placeholder="Customer, stock or VIN"
                aria-label="Search test drives"
              />
            </div>
            <Select value={sortOrder} onValueChange={sort => changeQueue({ sort })}>
              <SelectTrigger className="h-10 w-[9.5rem] shrink-0 rounded-[4px] px-2.5 text-[13px] sm:h-9" aria-label="Sort test drives">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="scheduled">Soonest first</SelectItem>
                <SelectItem value="recent">Latest first</SelectItem>
              </SelectContent>
            </Select>
            {loading && (
              <span className="text-xs text-muted-foreground" role="status">
                Refreshing…
              </span>
            )}
          </div>

          {!counts ? null : filteredTestDrives.length === 0 ? (
            <Panel className="flex flex-col items-center gap-3 px-4 py-12 text-center">
              <p className="text-sm text-muted-foreground">
                {counts.all > 0 && isFiltered ? 'No matching test drives' : 'No test drives'}
              </p>
              {counts.all > 0 && isFiltered && (
                <Track>
                  <Pill size="sm" className="max-md:h-10" onClick={resetFilters}>Reset filters</Pill>
                </Track>
              )}
            </Panel>
          ) : (
            <DeskTable aria-label="Test drives">
              <thead>
                <tr>
                  <Th className="w-28">When</Th>
                  <Th>Customer</Th>
                  <Th priority={2}>Vehicle</Th>
                  <Th priority={3}>License</Th>
                  <Th>Status</Th>
                  <Th className="w-0 max-md:hidden"><span className="sr-only">Actions</span></Th>
                </tr>
              </thead>
              <tbody>
                {filteredTestDrives.map(testDrive => {
                  const state = driveState(testDrive, snapshot)
                  return (
                    <Fragment key={testDrive.id}>
                      <Tr>
                        <Td className="whitespace-nowrap">
                          <p className="font-medium tabular-nums text-foreground">{formatTime(testDrive.scheduledTime, timeZone)}</p>
                          <p className="text-[12px] text-muted-foreground" title={formatDateTime(testDrive.scheduledTime, timeZone)}>{formatDay(testDrive.scheduledTime, timeZone, snapshot)}</p>
                        </Td>
                        <Td className="min-w-0">
                          {customerCell(testDrive)}
                          <p className="break-words text-xs text-muted-foreground">
                            {formatPhone(testDrive.lead?.phone) || testDrive.lead?.email || 'No contact'}
                            {testDrive.salesperson?.name ? ` · ${testDrive.salesperson.name}` : ''}
                          </p>
                          <p className="break-words text-xs md:hidden">{vehicleCell(testDrive)}</p>
                          <div className="mt-2 md:hidden">{driveActions(testDrive, 'all', 'start')}</div>
                          {testDrive.completed && !testDrive.noShow && !testDrive.cancelledAt && (
                            <p className="mt-0.5 break-words text-xs">
                              <span className="font-medium text-foreground">{interestLabels[testDrive.interestedLevel || ''] || testDrive.interestedLevel || '-'}</span>
                              {testDrive.feedback && <span className="whitespace-pre-line text-muted-foreground"> · {testDrive.feedback}</span>}
                            </p>
                          )}
                          {(testDrive.cancelledAt || testDrive.noShow) && (
                            <p className="text-xs text-muted-foreground">{testDrive.cancelledAt ? 'Cancelled' : 'No-show'}</p>
                          )}
                        </Td>
                        <Td priority={2} className="min-w-0">
                          {vehicleCell(testDrive)}
                          <p className="text-xs text-muted-foreground">
                            {testDrive.vehicle?.stockNumber && <Code>#{testDrive.vehicle.stockNumber}</Code>}
                            {testDrive.vehicle?.price != null && testDrive.vehicle.price > 0 && (
                              <span className="tabular-nums">{testDrive.vehicle?.stockNumber ? ' · ' : ''}{formatCurrency(testDrive.vehicle.price)}</span>
                            )}
                          </p>
                        </Td>
                        <Td priority={3}>{isOpen(testDrive) ? licenseStatus(testDrive) : <span className="text-muted-foreground">-</span>}</Td>
                        <Td><Status tone={state.tone}>{state.label}</Status></Td>
                        <Td className="max-md:hidden">{driveActions(testDrive, 'all')}</Td>
                      </Tr>
                      {completionRow(testDrive, 'all', 6)}
                    </Fragment>
                  )
                })}
              </tbody>
            </DeskTable>
          )}
          {pager('page', page, desk?.total ?? 0)}
        </section>

        <Dialog
          open={Boolean(noShowTarget)}
          onOpenChange={open => { if (!open && !updatingId) { setNoShowTarget(null); setNoShowError(null) } }}
        >
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>Mark no-show?</DialogTitle>
              <DialogDescription>
                {noShowTarget ? `${leadName(noShowTarget)} · ${vehicleName(noShowTarget)} · ${formatDateTime(noShowTarget.scheduledTime, timeZone)}` : null}
              </DialogDescription>
            </DialogHeader>
            {noShowError && <Notice tone="bad">{noShowError}</Notice>}
            <DialogFooter>
              <Track>
                <Pill variant="plain" className="max-sm:h-11" onClick={() => { setNoShowTarget(null); setNoShowError(null) }} disabled={Boolean(updatingId)}>
                  Cancel
                </Pill>
                <Pill variant="primary" className="max-sm:h-11" onClick={markNoShow} disabled={Boolean(updatingId)}>
                  {updatingId && updatingId === noShowTarget?.id ? 'Saving' : 'Mark no-show'}
                </Pill>
              </Track>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <Dialog
          open={Boolean(cancelTarget)}
          onOpenChange={open => { if (!open && !updatingId) { setCancelTarget(null); setCancelError(null) } }}
        >
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>Cancel this test drive?</DialogTitle>
              <DialogDescription>
                {cancelTarget ? `${leadName(cancelTarget)} · ${vehicleName(cancelTarget)} · ${formatDateTime(cancelTarget.scheduledTime, timeZone)}. The time goes back on the vehicle's schedule. This can't be undone.` : null}
              </DialogDescription>
            </DialogHeader>
            {cancelError && <Notice tone="bad">{cancelError}</Notice>}
            <DialogFooter>
              <Track>
                <Pill variant="plain" className="max-sm:h-11" onClick={() => { setCancelTarget(null); setCancelError(null) }} disabled={Boolean(updatingId)}>
                  Keep it
                </Pill>
                <Pill variant="primary" className="max-sm:h-11" onClick={confirmCancel} disabled={Boolean(updatingId)}>
                  {updatingId && updatingId === cancelTarget?.id ? 'Cancelling' : 'Cancel test drive'}
                </Pill>
              </Track>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <OperatorActionDialog
          open={Boolean(schedule)}
          title="Schedule test drive"
          fields={scheduleFields(vehicleOptions, vehicleLookup)}
          values={schedule?.values || {}}
          error={scheduleError}
          busy={scheduleBusy}
          submitLabel="Schedule"
          onValuesChange={values => { if (!submittingSchedule.current) setSchedule(current => (current ? { ...current, values } : null)) }}
          onSubmit={submitSchedule}
          onOpenChange={open => {
            if (!open && !submittingSchedule.current) {
              vehicleRequest.current++
              setSchedule(null)
              setScheduleError(null)
            }
          }}
        />
      </div>
    </PageContainer>
  )
}
