// Run from the repository root with node --test tests/vehicle-lookup.test.cjs
const test = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { runInNewContext } = require('node:vm')
const ts = require('typescript')

function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

// Exercise the real lookup and close callbacks, without rendering or submitting a booking.
const source = readFileSync('features/platform/test-drives/screens/TestDriveDeskPageClient.tsx', 'utf8')
const start = source.search(/  const (vehicleRequest|openSchedule) =/)
const end = source.indexOf('  const submitSchedule =', start)
const close = source.slice(source.indexOf('onSubmit={submitSchedule}')).match(/onOpenChange=\{(open => \{[\s\S]*?\n          \})\}/)
assert.ok(start >= 0 && end > start && close)
const js = ts.transpile(source.slice(start, end) + '\n;({ open: openSchedule, close: ' + close[1] + ' })', { target: ts.ScriptTarget.ES2022 })

function desk() {
  const pending = []
  const state = { options: [{ value: 'prior' }], error: null }
  const actions = runInNewContext(js, {
    crypto: { randomUUID: () => 'fixture' }, EMPTY_SCHEDULE: {},
    useRef: current => ({ current }), setNotice: () => {}, setSchedule: () => {},
    setScheduleError: value => { state.error = value },
    setVehicleOptions: value => { state.options = value }, setVehicleLookup: () => {},
    getTestDriveVehicles: () => { const d = deferred(); pending.push(d); return d.promise },
  })
  return { ...actions, pending, state }
}
const vehicles = id => ({ success: true, data: { vehicles: [{ id }] } })

test('opening clears stale vehicles before lookup finishes', async () => {
  const d = desk(), done = d.open()
  const count = d.state.options.length
  d.pending[0].resolve(vehicles('current'))
  await done
  assert.equal(count, 0)
})

test('older response cannot replace a reopened list', async () => {
  const d = desk(), first = d.open()
  d.close(false)
  const second = d.open()
  d.pending[1].resolve(vehicles('current'))
  await second
  d.pending[0].resolve(vehicles('old'))
  await first
  assert.equal(d.state.options[0].value, 'current')
})

test('a closed dialog ignores a late lookup failure', async () => {
  const d = desk(), done = d.open()
  d.close(false)
  d.pending[0].resolve({ success: false, error: 'late failure' })
  await done
  assert.equal(d.state.error, null)
})

test('a rejected lookup gives a retry instruction', async () => {
  const d = desk(), done = d.open()
  d.pending[0].reject(new Error('offline'))
  await done
  assert.match(d.state.error, /reopen to retry/)
})

test('current success still displays the vehicle', async () => {
  const d = desk(), done = d.open()
  d.pending[0].resolve(vehicles('current'))
  await done
  assert.equal(d.state.options[0].value, 'current')
  assert.equal(d.state.error, null)
})
