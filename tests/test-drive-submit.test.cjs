const test = require('node:test')
const assert = require('node:assert/strict')
const ts = require('typescript')
const src = require('node:fs').readFileSync('features/platform/test-drives/screens/TestDriveDeskPageClient.tsx', 'utf8')
const start = src.indexOf('  const vehicleRequest ='), end = src.indexOf('  const loadTestDrives =', start)
const close = src.slice(src.indexOf('onSubmit={submitSchedule}')).match(/onOpenChange=\{(open => \{[\s\S]*?\n          \})\}/)
assert.ok(start >= 0 && end > start && close)
const js = ts.transpile(src.slice(start, end) + '\n;({ openSchedule, submitSchedule, close: ' + close[1] + ' })', { target: ts.ScriptTarget.ES2022 })
function setup() {
  const calls = [], pending = []
  const state = { calls, pending, reloads: 0, notice: 'Earlier result', schedule: { idempotencyKey: 'original', values: {
    customerName: ' Buyer ', customerEmail: '', customerPhone: '', vehicleId: 'car', scheduledAt: '2030-01-05T11:45' } } }
  const api = require('node:vm').runInNewContext(js, Object.assign(state, {
    useRef: current => ({ current }), crypto: { randomUUID: () => 'other' }, EMPTY_SCHEDULE: {},
    setVehicleOptions() {}, setVehicleLookup() {}, getTestDriveVehicles: async () => ({ success: false }),
    setSchedule: value => { state.schedule = value }, setScheduleBusy: value => { state.busy = value },
    setScheduleError: value => { state.error = value }, setNotice: value => { state.notice = value },
    scheduleTestDrive: data => { calls.push(data); return new Promise((resolve, reject) => pending.push({ resolve, reject })) },
    loadTestDrives: async () => { state.reloads++ },
  }))
  return { state, api, send: () => api.submitSchedule({ preventDefault() {} }) }
}
test('only one booking in flight; closing or reopening cannot replace it', async () => {
  const { state, api, send } = setup(), original = state.schedule
  const one = send(), two = send()
  api.close(false); await api.openSchedule()
  const during = state.schedule
  for (const p of state.pending) p.resolve({ success: true })
  await Promise.all([one, two])
  assert.equal(state.calls.length, 1); assert.equal(during, original)
  assert.equal(state.reloads, 1); assert.equal(state.schedule, null); assert.equal(state.busy, false)
})
test('lost response releases busy state without replay or replacement key', async () => {
  const { state, send } = setup(), original = state.schedule
  const first = send(); state.pending[0].reject(Error('offline')); await first
  assert.equal(state.busy, false); assert.match(state.error, /unconfirmed/)
  assert.equal(state.schedule, original); assert.equal(state.calls.length, 1); assert.equal(state.reloads, 0)
  const second = send(); state.pending[1].resolve({ success: false, error: 'Unavailable' }); await second
  assert.equal(state.error, 'Unavailable'); assert.equal(state.busy, false); assert.equal(state.schedule, original)
  assert.deepEqual(state.calls[0], state.calls[1]); assert.equal(state.calls[1].idempotencyKey, 'original')
})
test('invalid vehicle never acquires a booking lock', async () => {
  const { state, send } = setup(); state.schedule.values.vehicleId = ''; await send()
  assert.equal(state.calls.length, 0); assert.match(state.error, /Vehicle/)
  state.schedule.values.vehicleId = 'car'; const sent = send(); state.pending[0].resolve({ success: true }); await sent
  assert.equal(state.reloads, 1)
})
