// Test-drive desk: each row action's name says which drive it acts on, without contact details, and still acts on that drive.
// The real desk screen with stand-in UI shells and deferred actions. Nothing is sent, and there is no network.
const test = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const ts = require('typescript')

const fileName = 'features/platform/test-drives/screens/TestDriveDeskPageClient.tsx'
const { outputText } = ts.transpileModule(readFileSync(fileName, 'utf8'), { fileName, compilerOptions: {
  module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
} })
const DAY = 86400000
const at = days => new Date(Date.UTC(2032, 0, 5, 18) + days * DAY).toISOString()
const drive = (id, firstName, days, over = {}) => ({ id, scheduledTime: at(days), driverLicenseVerified: false,
  lead: { id: 'l' + id, firstName, lastName: 'Ruiz', phone: '2025550147', email: 'private@example.test' },
  vehicle: { id: 'v', year: 2022, make: 'Honda', model: 'Civic', stockNumber: 'A-42' }, ...over })

function desk(testDrives, deck = []) {
  const slots = [], sent = [], pending = []
  let cursor
  const useState = initial => {
    const i = cursor++
    if (!(i in slots)) slots[i] = initial
    return [slots[i], value => { slots[i] = typeof value === 'function' ? value(slots[i]) : value }]
  }
  const send = name => input => new Promise((resolve, reject) => { sent.push([name, input.id ?? input]); pending.push({ resolve, reject }) })
  const initial = { testDrives, deck, total: testDrives.length, deckCount: deck.length, pageSize: 50, timeZone: 'America/New_York' }
  const jsx = (type, props) => ({ type, props })
  const imports = {
    react: { useState, useRef: current => useState({ current })[0] }, 'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    '@/features/platform/lib/format': { dayKey: value => new Date(value).toISOString().slice(0, 10), formatPhone: value => value },
    '../actions': { verifyTestDriveLicense: send('verify'), completeTestDrive: send('complete'), markTestDriveNoShow: send('no-show'), cancelTestDrive: send('cancel'), getTestDrives: async () => ({ success: true, data: initial }) },
  }
  class Clock extends Date { constructor(...args) { super(...(args.length ? args : [Clock.now()])) } static now() { return Date.parse(at(0)) } }
  const screen = {}
  Function('exports', 'require', 'Date', outputText)(screen, id => imports[id] ?? new Proxy({}, { get: (_, name) => name }), Clock)
  function* walk(node) {
    if (Array.isArray(node)) { for (const child of node) yield* walk(child) }
    else if (node?.props && !(node.type === 'Dialog' && !node.props.open)) { yield node; for (const child of Object.values(node.props)) yield* walk(child) }
  }
  const nodes = () => { cursor = 0; return [...walk(screen.TestDriveDeskPageClient({ initial, initialError: null }))] }
  const actions = () => nodes().filter(node => node.type === 'Pill' && ['No-show', 'Verify license', 'Complete', 'Cancel'].includes(node.props.children) && node.props.className === 'h-10 md:h-7')
  return {
    sent, pending, nodes,
    /** Names in order. Each row draws its actions twice, for phones and for desktops. */
    names: () => [...new Set(actions().map(node => node.props['aria-label'] ?? node.props.children))].map(name => name.replace(/\u202f/g, ' ')),
    texts: () => actions().map(node => [node.props['aria-label'] ?? '', node.props.children]),
    press(name) {
      const found = actions().find(node => node.props['aria-label']?.replace(/\u202f/g, ' ') === name)
      assert.ok(found, `no "${name}"`)
      assert.ok(!found.props.disabled, `"${name}" is off`)
      return found.props.onClick()
    },
    button: text => nodes().find(node => node.type === 'Pill' && node.props.children === text).props,
  }
}
const ANA = 'Ana Ruiz, 2022 Honda Civic #A-42, Jan 6, 1:00 PM', BEN = 'Ben Ruiz, 2022 Honda Civic #A-42, Jan 6, 1:00 PM'

for (const section of ['today', 'all']) {
  test(section + ': outcome Cancel restores only the visible Complete for that row unless focus moved', () => {
    const rows = [drive('a', 'Ana', 1), drive('b', 'Ben', 1, { driverLicenseVerified: true })]
    const page = desk(rows, rows)
    const id = 'complete-' + section + ':b'
    const focused = []
    for (const moved of [false, true]) {
      page.nodes().find(n => n.props['aria-controls'] === id).props.onClick()
      const row = page.nodes().find(n => n.props.id === id)
      const cancel = page.nodes().find(n => n.type === 'Pill' && n.props.children === 'Cancel' && !n.props['aria-label'])
      const button = (key, visible) => ({ getAttribute: () => key, getClientRects: () => visible ? [{}] : [], focus: () => focused.push(visible ? key : 'hidden') })
      const currentTarget = { ownerDocument: {}, closest: () => ({
        id: row.props.id,
        previousElementSibling: { querySelectorAll: () => [button('other', true), button(id, false), button(id, true)] },
      }) }
      currentTarget.ownerDocument.activeElement = moved ? {} : currentTarget
      cancel.props.onClick({ currentTarget })
      assert.equal(page.nodes().some(n => n.props.id === id), false)
      assert.deepEqual(focused, [id])
      assert.deepEqual(page.sent, [])
    }
  })
}

test('two rows never share an action name, and each starts with its visible text', () => {
  const page = desk([drive('a', 'Ana', 1), drive('b', 'Ben', 1)], [drive('c', 'Ana', -1)])
  assert.deepEqual(page.names(), [
    'No-show: Ana Ruiz, 2022 Honda Civic #A-42, Jan 4, 1:00 PM', 'Verify license: Ana Ruiz, 2022 Honda Civic #A-42, Jan 4, 1:00 PM', 'Complete: Ana Ruiz, 2022 Honda Civic #A-42, Jan 4, 1:00 PM',
    ...[ANA, BEN].flatMap(who => [`Verify license: ${who}`, `Complete: ${who}`, `Cancel: ${who}`]),
  ])
  for (const [name, text] of page.texts()) assert.ok(name.startsWith(text))
})

test('the same customer on another day or in another car is told apart', () => {
  const car = stockNumber => ({ vehicle: { id: stockNumber, year: 2022, make: 'Honda', model: 'Civic', stockNumber } })
  assert.equal(desk([drive('a', 'Ana', 1), drive('b', 'Ana', 2), drive('c', 'Ana', 1, car('B-7'))]).names().length, 9)
})

test('missing details use the words on the row, and contact details are never spoken', () => {
  const page = desk([
    drive('a', '', 1, { lead: { id: 'x', firstName: '', lastName: '', phone: '2025550147', email: 'private@example.test' }, vehicle: null }),
    drive('b', '', 1, { lead: null, scheduledTime: null }),
  ])
  assert.deepEqual(page.names().filter(name => name.startsWith('Complete')), ['Complete: Unnamed lead, No vehicle chosen, Jan 6, 1:00 PM', 'Complete: Walk-in guest, 2022 Honda Civic #A-42, Unscheduled'])
  assert.doesNotMatch(page.names().join(), /2025550147|example\.test|undefined|null/)
})

test('a named action acts on its own drive; after a lost reply the names return and nothing is resent', async () => {
  const page = desk([drive('a', 'Ana', 1), drive('b', 'Ben', 1)])
  const work = page.press(`Verify license: ${BEN}`)
  assert.deepEqual(page.sent, [['verify', 'b']])
  page.pending[0].reject(new Error('offline'))
  await work
  assert.deepEqual(page.names(), [])
  await page.button('Retry').onClick()
  assert.ok(page.names().includes(`Verify license: ${BEN}`))
  assert.equal(page.sent.length, 1)
})

test('normal: Cancel and No-show still ask first and name the same drive', async () => {
  const page = desk([drive('a', 'Ana', 1), drive('b', 'Ben', 1)], [drive('c', 'Cy', -1)])
  page.nodes().filter(node => node.type === 'Pill' && node.props.children === 'Cancel' && node.props.className === 'h-10 md:h-7').at(-1).props.onClick()
  assert.deepEqual(page.sent, [])
  const work = page.button('Cancel test drive').onClick()
  assert.deepEqual(page.sent, [['cancel', 'b']])
  page.pending[0].resolve({ success: true })
  await work
  page.button('No-show').onClick()
  page.button('Mark no-show').onClick()
  assert.deepEqual(page.sent.at(-1), ['no-show', 'c'])
})
