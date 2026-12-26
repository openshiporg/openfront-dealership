// Scheduling a test drive: the Vehicle field says loading, not loaded or no stock, and never mistakes one for another.
// The real desk screen and dialog with deferred lookups. UI shells are stand-ins; nothing is booked, and there is no network.
const test = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const ts = require('typescript')
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')

const h = React.createElement
const show = ({ children }) => h(React.Fragment, null, children)
function load(file, imports) {
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), { fileName: file, compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  } })
  const out = {}
  Function('exports', 'require', outputText)(out, id => imports[id] ?? (id.startsWith('react') ? require(id) : new Proxy({}, { get: () => show })))
  return out
}
const { OperatorActionDialog } = load('features/platform/components/OperatorActionDialog.tsx', {
  './desk': { Notice: ({ children }) => h('p', { role: 'alert' }, children), Pill: 'button', Track: show },
  '@/components/ui/input': { Input: 'input' },
  '@/components/ui/select': { Select: show, SelectTrigger: show, SelectContent: show, SelectValue: ({ placeholder }) => h('output', null, placeholder), SelectItem: ({ value, children }) => h('option', { value }, children) },
})

function desk() {
  const slots = [], lookups = []
  let cursor
  const useState = initial => {
    const i = cursor++
    if (!(i in slots)) slots[i] = initial
    return [slots[i], value => { slots[i] = typeof value === 'function' ? value(slots[i]) : value }]
  }
  const { TestDriveDeskPageClient } = load('features/platform/test-drives/screens/TestDriveDeskPageClient.tsx', {
    react: { useState, useRef: current => useState({ current })[0], Fragment: React.Fragment },
    '@/features/platform/components/OperatorActionDialog': { OperatorActionDialog },
    '@/features/platform/components/desk': { ...Object.fromEntries(['Attention', 'Code', 'DeskHeader', 'DeskSection', 'DeskTable', 'Figure', 'Notice', 'Panel', 'Segmented', 'Status', 'Td', 'Th', 'Tr', 'Track'].map(name => [name, show])), Pill: 'button' },
    '../actions': { getTestDriveVehicles: () => new Promise((resolve, reject) => lookups.push({ resolve, reject })), scheduleTestDrive: assert.fail },
  })
  function find(match) {
    cursor = 0
    const walk = node => Array.isArray(node) ? node.map(walk).find(Boolean) : !node?.props ? undefined : match(node) ? node : Object.values(node.props).map(walk).find(Boolean)
    return walk(TestDriveDeskPageClient({ initial: null, initialError: null }))
  }
  const dialog = () => find(node => node.type === OperatorActionDialog)
  const settle = () => new Promise(resolve => setImmediate(resolve))
  return {
    open: () => find(node => node.type === 'button' && [node.props.children].flat().includes('Schedule test drive')).props.onClick(),
    close: () => dialog().props.onOpenChange(false),
    submit: () => dialog().props.onSubmit({ preventDefault() {} }),
    async answer(i, result) { result instanceof Error ? lookups[i].reject(result) : lookups[i].resolve(result); await settle() },
    /** What the dialog shows: the Vehicle field, its choices and any error. */
    shown() {
      const html = renderToStaticMarkup(dialog())
      return { vehicle: html.match(/<output>(.*?)<\/output>/)?.[1], choices: [...html.matchAll(/<option value="([^"]*)"/g)].map(match => match[1]), error: html.match(/role="alert">(.*?)<\/p>/)?.[1] ?? null }
    },
  }
}
const stock = (...ids) => ({ success: true, data: { vehicles: ids.map(id => ({ id, make: 'Ford' })) } })
const LOADING = { vehicle: 'Loading vehicles…', choices: [], error: null }

test('while the lookup runs the field says loading, not that there is no stock', async () => {
  const page = desk()
  page.open()
  assert.deepEqual(page.shown(), LOADING)
  await page.answer(0, stock('car'))
  assert.deepEqual(page.shown(), { vehicle: 'Select vehicle', choices: ['car'], error: null })
})

for (const [name, answer, error] of [['refused', { success: false, error: 'Unable to load' }, /^Unable to load$/], ['lost', new Error('private transport error'), /^Could not load vehicles\. Close and reopen to retry\.$/]]) {
  test(`a ${name} lookup never claims there is no stock, and reopening recovers`, async () => {
    const page = desk()
    page.open()
    await page.answer(0, answer)
    assert.equal(page.shown().vehicle, 'Vehicles not loaded')
    assert.match(page.shown().error, error)
    await page.submit()
    assert.equal(page.shown().vehicle, 'Vehicles not loaded', 'a form error does not hide the failed lookup')
    page.close()
    page.open()
    assert.deepEqual(page.shown(), LOADING)
    await page.answer(1, stock('car'))
    assert.deepEqual(page.shown(), { vehicle: 'Select vehicle', choices: ['car'], error: null })
  })
}

test('a late answer for a closed form does not change the reopened one', async () => {
  for (const late of [new Error('late'), { success: false, error: 'late' }, stock()]) {
    const page = desk()
    page.open()
    page.close()
    page.open()
    await page.answer(0, late)
    assert.deepEqual(page.shown(), LOADING)
  }
})

test('normal: real empty stock still says so, and stops saying so once there is stock', async () => {
  const page = desk()
  page.open()
  await page.answer(0, stock())
  assert.deepEqual(page.shown(), { vehicle: 'No available vehicles', choices: [], error: 'No available vehicles' })
  page.close()
  page.open()
  await page.answer(1, stock('car', 'van'))
  assert.deepEqual(page.shown(), { vehicle: 'Select vehicle', choices: ['car', 'van'], error: null })
})
