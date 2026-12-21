'use server'

import { revalidatePath } from 'next/cache'
import { getDealershipTimeZone } from '../../lib/dealershipTimeZone'
import { zonedDayBounds } from '../../crm/lib/leadOptions'

import { keystoneClient } from '@/features/dashboard/lib/keystoneClient'

export type TestDrive = {
  id: string
  scheduledTime: string | null
  completed: boolean | null
  noShow: boolean | null
  cancelledAt: string | null
  driverLicenseVerified: boolean | null
  feedback: string | null
  interestedLevel: string | null
  lead: { id: string; firstName: string | null; lastName: string | null; email: string | null; phone: string | null; status: string | null } | null
  vehicle: { id: string; year: number | null; make: string | null; model: string | null; stockNumber: string | null; vin: string | null; price: number | null } | null
  salesperson: { id: string; name: string | null; email: string | null } | null
}

const TEST_DRIVES_PATH = '/dashboard/platform/test-drives'

export type QueueFilter = 'today' | 'upcoming' | 'past-due' | 'completed' | 'no-show' | 'cancelled' | 'all'
export type DeskOptions = { filter?: QueueFilter; sort?: string; search?: string; page?: number; deckPage?: number; asOf?: number }
export type DeskData = {
  testDrives: TestDrive[]; deck: TestDrive[]; deckCount: number; total: number
  today: number; upcoming: number; pastDue: number; completed: number; noShow: number; cancelled: number; all: number
  asOf: number; pageSize: number; timeZone: string
}

const PAGE_SIZE = 50
export async function getTestDrives({ filter = 'upcoming', sort = 'scheduled', search = '', page = 0, deckPage = 0, asOf = Date.now() }: DeskOptions = {}) {
  const invalid = { success: false as const, error: 'Invalid test drive filters.' }
  if (![page, deckPage].every(n => Number.isSafeInteger(n) && n >= 0 && n <= 40_000_000) ||
      !Number.isSafeInteger(asOf) || asOf <= 0 || asOf > Date.now() || typeof search !== 'string' || search.length > 120 ||
      typeof filter !== 'string' || !['scheduled', 'recent'].includes(sort)) return invalid
  const timeZone = await getDealershipTimeZone()
  const { start, end } = zonedDayBounds(timeZone, asOf)
  const instant = new Date(asOf).toISOString()
  const live = { cancelledAt: { equals: null } }
  const open = { ...live, completed: { equals: false }, noShow: { equals: false } }
  const queues = {
    today: { scheduledTime: { gte: start, lt: end } },
    upcoming: { ...open, scheduledTime: { gte: instant } },
    'past-due': { ...open, scheduledTime: { lt: instant } },
    completed: { ...live, completed: { equals: true }, noShow: { equals: false } },
    'no-show': { ...live, noShow: { equals: true } },
    cancelled: { cancelledAt: { not: { equals: null } } },
    all: {},
  }
  if (!Object.prototype.hasOwnProperty.call(queues, filter)) return invalid
  const terms = search.trim().split(/\s+/).filter(Boolean)
  if (terms.length > 12) return invalid
  const matches = terms.map(term => {
    const text = { contains: term.replace(/[\\%_]/g, '\\$&'), mode: 'insensitive' }
    return { OR: [
      { lead: { firstName: text } }, { lead: { lastName: text } },
      { vehicle: { make: text } }, { vehicle: { model: text } },
      { vehicle: { stockNumber: text } }, { vehicle: { vin: text } },
      ...(/^\d{4}$/.test(term) ? [{ vehicle: { year: { equals: Number(term) } } }] : []),
    ] }
  })
  // Keep the request-authenticated Keystone filters on both lists and every count.
  const response = await keystoneClient<Omit<DeskData, 'asOf' | 'pageSize' | 'timeZone'>>(`
    query TestDriveDesk($where: TestDriveWhereInput!, $order: [TestDriveOrderByInput!]!, $take: Int!, $skip: Int!,
      $deck: TestDriveWhereInput!, $deckSkip: Int!, $today: TestDriveWhereInput!, $upcoming: TestDriveWhereInput!,
      $pastDue: TestDriveWhereInput!, $completed: TestDriveWhereInput!, $noShow: TestDriveWhereInput!, $cancelled: TestDriveWhereInput!) {
      testDrives(where: $where, orderBy: $order, take: $take, skip: $skip) { ...DeskRow }
      total: testDrivesCount(where: $where)
      deck: testDrives(where: $deck, orderBy: [{ scheduledTime: asc }, { id: asc }], take: $take, skip: $deckSkip) { ...DeskRow }
      deckCount: testDrivesCount(where: $deck)
      today: testDrivesCount(where: $today)
      upcoming: testDrivesCount(where: $upcoming)
      pastDue: testDrivesCount(where: $pastDue)
      completed: testDrivesCount(where: $completed)
      noShow: testDrivesCount(where: $noShow)
      cancelled: testDrivesCount(where: $cancelled)
      all: testDrivesCount
    }
    fragment DeskRow on TestDrive {
        id
        scheduledTime
        completed
        noShow
        cancelledAt
        driverLicenseVerified
        feedback
        interestedLevel
        lead { id firstName lastName email phone status }
        vehicle { id year make model stockNumber vin price }
        salesperson { id name email }
    }
  `, {
    where: { AND: [queues[filter], ...matches] }, take: PAGE_SIZE, skip: page * PAGE_SIZE,
    order: [{ scheduledTime: sort === 'recent' ? 'desc' : 'asc' }, { id: 'asc' }],
    deck: { ...open, scheduledTime: { lt: end } }, deckSkip: deckPage * PAGE_SIZE,
    today: queues.today, upcoming: queues.upcoming, pastDue: queues['past-due'],
    completed: queues.completed, noShow: queues['no-show'], cancelled: queues.cancelled,
  }, { cache: 'no-store' })
  if (!response.success) return response
  const data = response.data
  if (!Array.isArray(data?.testDrives) || !Array.isArray(data?.deck) ||
      ![data.total, data.deckCount, data.today, data.upcoming, data.pastDue, data.completed, data.noShow, data.cancelled, data.all].every(n => Number.isSafeInteger(n) && n >= 0)) {
    return { success: false as const, error: 'Incomplete test drive schedule.' }
  }
  return { success: true as const, data: { ...data, asOf, pageSize: PAGE_SIZE, timeZone } }
}

export async function verifyTestDriveLicense(id: string) {
  const response = await keystoneClient(`
    mutation VerifyLicense($data: TestDriveWorkflowInput!) {
      updateTestDriveWorkflow(data: $data) { id driverLicenseVerified }
    }
  `, { data: { id, action: 'verify-license', idempotencyKey: `test-drive:${id}:verify-license` } })
  if (response.success) revalidatePath(TEST_DRIVES_PATH)
  return response
}

export async function completeTestDrive(data: { id: string; interestedLevel: string; feedback: string }) {
  const response = await keystoneClient(`
    mutation CompleteTestDrive($data: TestDriveWorkflowInput!) {
      updateTestDriveWorkflow(data: $data) { id completed interestedLevel feedback lead { id status lastContact } }
    }
  `, {
    data: {
      id: data.id,
      action: 'complete',
      interestedLevel: data.interestedLevel,
      feedback: data.feedback,
      idempotencyKey: `test-drive:${data.id}:complete`,
    },
  })
  if (response.success) revalidatePath(TEST_DRIVES_PATH)
  return response
}

export async function markTestDriveNoShow(id: string) {
  const response = await keystoneClient(`
    mutation MarkTestDriveNoShow($data: TestDriveWorkflowInput!) {
      updateTestDriveWorkflow(data: $data) { id completed noShow }
    }
  `, { data: { id, action: 'no-show', idempotencyKey: `test-drive:${id}:no-show` } })
  if (response.success) revalidatePath(TEST_DRIVES_PATH)
  return response
}

/** Staff cancel: same end state as the customer's own cancel, and it frees the vehicle's slot. */
export async function cancelTestDrive(id: string) {
  const response = await keystoneClient(`
    mutation CancelTestDrive($data: TestDriveWorkflowInput!) {
      updateTestDriveWorkflow(data: $data) { id completed cancelledAt }
    }
  `, { data: { id, action: 'cancel', idempotencyKey: `test-drive:${id}:cancel` } })
  if (response.success) revalidatePath(TEST_DRIVES_PATH)
  return response
}

export type TestDriveVehicleOption = { id: string; year: number | null; make: string | null; model: string | null; stockNumber: string | null }

export async function getTestDriveVehicles() {
  return keystoneClient<{ vehicles: TestDriveVehicleOption[] }>(`
    query TestDriveVehicles {
      vehicles(where: { status: { equals: "available" } }, orderBy: [{ stockNumber: asc }], take: 200) {
        id year make model stockNumber
      }
    }
  `, {}, { cache: 'no-store' })
}

type SchedulePayload = { ok: boolean; errorCode?: string | null; errorMessage?: string | null; testDriveId?: string | null }

/** Schedules a phone or walk-in customer through the same command the storefront uses. */
export async function scheduleTestDrive(data: {
  customerName: string
  customerEmail: string
  customerPhone: string
  preferredDate: string
  preferredTime: string
  vehicleId: string
  idempotencyKey: string
}) {
  const response = await keystoneClient<{ submitTestDrive: SchedulePayload }>(`
    mutation ScheduleTestDrive($data: SubmitTestDriveInput!) {
      submitTestDrive(data: $data) { ok errorCode errorMessage testDriveId }
    }
  `, { data })
  if (!response.success) return response
  const payload = response.data.submitTestDrive
  if (!payload?.ok) return { success: false as const, error: payload?.errorMessage || 'Unable to schedule test drive' }
  revalidatePath(TEST_DRIVES_PATH)
  return { success: true as const, data: payload }
}
