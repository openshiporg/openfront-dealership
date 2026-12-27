// Test-drive desk: a day whose drives are all closed never reads as a day without drives.
// The real screen and desk query over in-memory drives on a fixed clock. UI shells are stand-ins; no database or network.
const test = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const ts = require('typescript')

const NOW = Date.parse('2032-01-05T22:00:00Z') // Monday, 5 PM at the dealership
class Clock extends Date { constructor(...args) { super(...(args.length ? args : [NOW])) } static now() { return NOW } }
function load(fileName, imports, clock = Clock) {
  const { outputText } = ts.transpileModule(readFileSync(fileName, 'utf8'), { fileName, compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  } })
  const out = {}
  Function('exports', 'require', 'Date', outputText)(out, id => imports[id] ?? new Proxy({}, { get: (_, name) => name }), clock)
  return out
}
const matches = (row, where) => Object.entries(where ?? {}).every(([key, rule]) => key === 'AND' ? rule.every(part => matches(row, part))
  : key === 'OR' ? rule.some(part => matches(row, part)) : key === 'not' ? !matches(row, rule) : key === 'mode' ? true
  : key === 'equals' ? row === rule : row == null ? false : key === 'gte' ? row >= rule : key === 'lt' ? row < rule
  : key === 'contains' ? row.toLowerCase().includes(rule.toLowerCase()) : matches(row[key], rule))
const drive = (id, scheduledTime, over = {}) => ({ id, scheduledTime: new Date(scheduledTime).toISOString(), completed: false, noShow: false, cancelledAt: null, driverLicenseVerified: true, lead: { id, firstName: id, lastName: '' }, vehicle: null, ...over })
const MORNING = '2032-01-05T15:00:00Z', done = { completed: true }, missed = { completed: true, noShow: true }, cancelled = { cancelledAt: MORNING }

async function desk(drives, clientClock = Clock, initialError = null) {
  const db = { drives, down: false }
  const keystoneClient = async (_query, v) => {
    if (db.down) return { success: false, error: 'Unable to load' }
    const list = where => db.drives.filter(row => matches(row, where)), count = where => list(where).length
    return { success: true, data: {
      testDrives: list(v.where).slice(v.skip, v.skip + v.take), total: count(v.where), deck: list(v.deck).slice(v.deckSkip, v.deckSkip + v.take), deckCount: count(v.deck),
      today: count(v.today), upcoming: count(v.upcoming), pastDue: count(v.pastDue), completed: count(v.completed), noShow: count(v.noShow), cancelled: count(v.cancelled), all: db.drives.length,
    } }
  }
  const actions = load('features/platform/test-drives/actions/index.ts', {
    'next/cache': { revalidatePath() {} }, '@/features/dashboard/lib/keystoneClient': { keystoneClient },
    '../../lib/dealershipTimeZone': { getDealershipTimeZone: async () => 'America/New_York' }, '../../crm/lib/leadOptions': load('features/platform/crm/lib/leadOptions.ts', {}),
  })
  const slots = []
  let cursor
  const useState = initial => {
    const i = cursor++
    if (!(i in slots)) slots[i] = initial
    return [slots[i], value => { slots[i] = typeof value === 'function' ? value(slots[i]) : value }]
  }
  const jsx = (type, props) => ({ type, props })
  const { TestDriveDeskPageClient } = load('features/platform/test-drives/screens/TestDriveDeskPageClient.tsx', {
    react: { useState, useRef: current => useState({ current })[0] }, 'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    '@/features/platform/lib/format': { dayKey: value => new Date(value).toISOString().slice(0, 10), formatPhone: () => '' }, '../actions': actions,
  }, clientClock)
  const first = await actions.getTestDrives()
  function* walk(node) {
    if (Array.isArray(node)) { for (const child of node) yield* walk(child) }
    else if (node?.props && !(node.type === 'Dialog' && !node.props.open)) { yield node; for (const child of Object.values(node.props)) yield* walk(child) }
  }
  const nodes = from => { cursor = 0; return [...walk(from ?? TestDriveDeskPageClient({ initial: initialError ? null : first.data, initialError }))] }
  const section = () => nodes(nodes().find(node => node.type === 'DeskSection'))
  const settle = () => new Promise(resolve => setImmediate(resolve))
  return {
    db, nodes,
    /** The top section's message or rows, beside the day's count in the header. */
    shown: () => ({ message: section().find(node => node.type === 'p' && node.props.className === 'text-[13px] text-muted-foreground')?.props.children, rows: section().filter(node => node.type === 'Tr').length, today: nodes().find(node => node.type === 'DeskHeader').props.meta.split(' · ')[0] }),
    list: () => nodes().filter(node => node.type === 'p' && node.props.className === 'text-sm text-muted-foreground').map(node => node.props.children)[0],
    async press(label, from = nodes()) { from.find(node => node.type === 'Pill' && [node.props.children].flat().includes(label)).props.onClick(); await settle() },
    pressInSection(label) { return this.press(label, section()) },
    async search(value) { nodes().find(node => node.type === 'Input').props.onChange({ target: { value } }); await settle() },
    failed: () => nodes().some(node => node.type === 'Notice' && node.props.tone === 'bad'),
  }
}

test('a fully worked day says no open drives are left, beside the same day\'s count', async () => {
  const page = await desk([drive('a', MORNING, done), drive('b', MORNING, missed), drive('c', MORNING, cancelled)])
  assert.deepEqual(page.shown(), { message: 'No open drives left today', rows: 0, today: '3 today' })
})

test('a rerender after a drive starts keeps its queue badge on the displayed snapshot', async () => {
  let time = NOW
  class Client extends Clock { static now() { return time } }
  const page = await desk([drive('Alex', NOW)], Client)
  const badges = () => page.nodes().filter(n => n.type === 'Status').map(n => n.props.children)
  assert.ok(badges().includes('Upcoming'))
  time += 5 * 60_000
  await page.press('Complete') // expand only, no write
  assert.equal(page.nodes().find(n => n.type === 'Segmented').props.options.find(o => o.value === 'upcoming').count, 1)
  assert.ok(badges().includes('Upcoming'))
  assert.ok(!badges().includes('Past due'))
  assert.match(page.nodes().find(n => n.type === 'DeskHeader').props.meta, /as of .*5:00 PM/i)
})

test('the message follows the day: open, then finished, then booked again', async () => {
  const page = await desk([drive('a', MORNING)])
  assert.deepEqual(page.shown(), { message: undefined, rows: 1, today: '1 today' })
  page.db.drives = [drive('a', MORNING, done)]
  await page.press('Refresh')
  assert.equal(page.shown().message, 'No open drives left today')
  page.db.drives.push(drive('b', '2032-01-05T23:00:00Z'))
  await page.press('Refresh')
  assert.deepEqual(page.shown(), { message: undefined, rows: 1, today: '2 today' })
})

test('searching the list below does not change what the day section says', async () => {
  const page = await desk([drive('a', MORNING, done)])
  await page.search('nobody')
  assert.equal(page.list(), 'No matching test drives')
  assert.equal(page.shown().message, 'No open drives left today')
})

test('a page emptied by someone else does not claim the day is finished', async () => {
  const page = await desk(Array.from({ length: 51 }, (_, i) => drive('d' + i, MORNING)))
  page.db.drives = page.db.drives.slice(0, 50)
  await page.pressInSection('Next')
  assert.equal(page.shown().message, 'No open drives on this page')
  await page.pressInSection('Previous')
  assert.equal(page.shown().rows, 50)
})

for (const cold of [true, false]) {
  test((cold ? 'initial failure' : 'failed refresh') + ' hides unconfirmed totals until Retry returns', async () => {
    const page = await desk([drive('a', MORNING)], Clock, cold ? 'offline' : null)
    const header = () => page.nodes().find(n => n.type === 'DeskHeader').props
    const counts = () => page.nodes().find(n => n.type === 'Segmented').props.options.map(o => o.count)
    if (!cold) {
      page.db.down = true
      await page.press('Refresh')
    }
    assert.equal(header().status, 'Unavailable')
    assert.match(header().meta, /unavailable/i)
    assert.ok(counts().every(count => count === undefined))
    page.db.down = false
    page.db.drives = []
    const retry = page.press('Retry')
    assert.match(header().status, /loading/i)
    assert.match(header().meta, /loading/i)
    assert.ok(counts().every(count => count === undefined))
    assert.equal(page.list(), undefined)
    await retry
    assert.equal(header().status, '0 today')
    assert.ok(counts().every(count => count === 0))
    assert.equal(page.list(), 'No test drives')
  })
}

test('a loading or failed reload claims nothing about the day, and Retry brings the message back', async () => {
  const page = await desk([drive('a', MORNING, done)])
  page.db.down = true
  await page.press('Refresh')
  assert.ok(page.failed())
  assert.equal(page.shown().message, undefined)
  page.db.down = false
  const retry = page.press('Retry')
  assert.equal(page.shown().message, undefined, 'nothing is claimed while loading')
  await retry
  assert.equal(page.shown().message, 'No open drives left today')
})

test('normal: a day with no drives still says so, whatever happened on other days', async () => {
  const page = await desk([drive('old', '2032-01-04T15:00:00Z', done), drive('next', '2032-01-06T15:00:00Z')])
  assert.deepEqual(page.shown(), { message: 'No drives today', rows: 0, today: '0 today' })
  assert.equal((await desk([])).shown().message, 'No drives today')
  assert.equal((await desk([drive('late', '2032-01-04T15:00:00Z')])).shown().rows, 1, 'an open drive from yesterday is still listed')
})
