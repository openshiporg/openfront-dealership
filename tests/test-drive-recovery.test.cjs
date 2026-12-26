const test = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { runInNewContext } = require('node:vm')
const ts = require('typescript')

// Run the screen's event handlers against deferred actions, without a network or database.
const source = readFileSync('features/platform/test-drives/screens/TestDriveDeskPageClient.tsx', 'utf8')
const js = ts.transpileModule(source, { fileName: 'desk.tsx', compilerOptions: {
  module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
} }).outputText

function mount(read) {
  const slots = [], calls = [], pending = [], alerts = []
  let cursor, reloads = 0
  function useState(initial) {
    const i = cursor++
    if (!(i in slots)) slots[i] = initial
    return [slots[i], value => { slots[i] = typeof value === 'function' ? value(slots[i]) : value }]
  }
  const drive = (id, days, verified) => ({ id, driverLicenseVerified: verified,
    scheduledTime: new Date(Date.now() + days * 86400000).toISOString() })
  const initial = { testDrives: [drive('a', 2, true), drive('b', 3, false)], deck: [drive('c', -1, true)],
    total: 2, deckCount: 1, pageSize: 50, timeZone: 'UTC' }
  const send = input => new Promise((resolve, reject) => { calls.push(input); pending.push({ resolve, reject }) })
  const jsx = (type, props) => ({ type, props })
  const imports = {
    react: { useState, useRef: current => useState({ current })[0] },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    '@/features/platform/lib/format': { dayKey: v => new Date(v).toISOString().slice(0, 10), formatPhone: () => '' },
    '../actions': { cancelTestDrive: send, markTestDriveNoShow: send, completeTestDrive: send, verifyTestDriveLicense: send,
      getTestDrives: async () => { reloads++; return read ? read(initial) : { success: true, data: initial } } },
  }
  const screen = {}
  const tags = new Proxy({}, { get: (_, name) => name })
  runInNewContext(js, { exports: screen, require: id => imports[id] ?? tags, alert: message => alerts.push(message) })
  function* walk(node) {
    if (Array.isArray(node)) { for (const child of node) yield* walk(child) }
    else if (node?.props && !(node.type === 'Dialog' && !node.props.open)) {
      yield node
      for (const child of Object.values(node.props)) yield* walk(child)
    }
  }
  const find = (type, label) => {
    cursor = 0
    const tree = screen.TestDriveDeskPageClient({ initial, initialError: null })
    return [...walk(tree)].find(n => n.type === type && (!label || [n.props.children].flat().some(value => value === label)))?.props
  }
  const button = label => {
    const props = find('Pill', label)
    assert.ok(props, label)
    return props
  }
  return { calls, pending, alerts, find, button, reloads: () => reloads }
}

for (const [open, submit, id] of [['Cancel', 'Cancel test drive', 'a'], ['No-show', 'Mark no-show', 'c']]) {
  test(open + ': a refusal stays visible and confirmation refreshes exactly once', async () => {
    const ui = mount()
    ui.button(open).onClick()
    const first = ui.button(submit).onClick()
    ui.pending[0].resolve({ success: false, error: 'Check status' })
    await first
    assert.equal(ui.find('Notice').children, 'Check status')
    assert.equal(ui.button(submit).disabled, false)
    assert.equal(ui.reloads(), 0)
    const second = ui.button(submit).onClick()
    ui.pending[1].resolve({ success: true })
    await second
    assert.equal(ui.find('Dialog'), undefined)
    assert.equal(ui.reloads(), 1)
    assert.deepEqual(ui.calls, [id, id])
  })

  test(open + ': a lost reply releases the dialog and offers a read-only recovery', async () => {
    const ui = mount()
    ui.button(open).onClick()
    const request = ui.button(submit).onClick()
    ui.pending[0].reject(Error('offline'))
    await request
    assert.equal(ui.find('Dialog'), undefined)
    assert.equal(ui.find('Notice').tone, 'bad')
    assert.equal(ui.reloads(), 0)
    await ui.button('Retry').onClick()
    assert.equal(ui.reloads(), 1)
    assert.deepEqual(ui.calls, [id])
    assert.equal(ui.button(open).disabled, false)
  })
}

test('completion with an unknown outcome preserves the draft without resending', async () => {
  const ui = mount()
  ui.button('Complete').onClick()
  ui.find('Textarea').onChange({ target: { value: 'Call Friday' } })
  const request = ui.button('Complete drive').onClick()
  ui.pending[0].reject(Error('offline'))
  await request
  assert.equal(ui.find('Textarea'), undefined)
  await ui.button('Retry').onClick()
  assert.equal(ui.find('Textarea').value, 'Call Friday')
  assert.equal(ui.calls.length, 1)
})

test('an older list read cannot restore stale rows after a lost verification reply', async () => {
  let finish
  const ui = mount(data => new Promise(resolve => { finish = () => resolve({ success: true, data }) }))
  const request = ui.button('Verify license').onClick()
  const refresh = ui.button('Refresh').onClick()
  ui.pending[0].reject(Error('lost reply'))
  await request
  finish()
  await refresh
  assert.equal(ui.find('Notice').tone, 'bad')
  assert.equal(ui.find('Pill', 'Verify license'), undefined)
  const reload = ui.button('Retry').onClick()
  finish()
  await reload
  assert.equal(ui.button('Verify license').disabled, false)
  assert.deepEqual(ui.calls, ['b'])
})

test('failed completion retains the editor and submitted draft; success closes it', async () => {
  const ui = mount()
  ui.button('Complete').onClick()
  ui.find('Textarea').onChange({ target: { value: 'Return Saturday' } })
  const first = ui.button('Complete drive').onClick()
  ui.pending[0].resolve({ success: false, error: 'Check outcome' })
  await first
  assert.match(ui.alerts[0], /Check outcome/)
  assert.equal(ui.find('Textarea')?.value, 'Return Saturday')
  assert.equal(ui.reloads(), 0)
  const second = ui.button('Complete drive').onClick()
  ui.pending[1].resolve({ success: true })
  await second
  assert.equal(ui.find('Textarea'), undefined)
  assert.equal(ui.calls[1].feedback, 'Return Saturday')
  assert.equal(ui.reloads(), 1)
})

test('a second row cannot overwrite the active update or dispatch from a stale handler', async () => {
  const ui = mount()
  const stale = ui.button('Verify license').onClick
  ui.button('Complete').onClick()
  const request = ui.button('Complete drive').onClick()
  assert.equal(ui.button('Verify license').disabled, true)
  assert.equal(ui.find('Textarea').disabled, true)
  void stale()
  assert.equal(ui.calls.length, 1)
  ui.pending[0].resolve({ success: true })
  await request
  assert.equal(ui.button('Verify license').disabled, false)
  assert.equal(ui.reloads(), 1)
})
