// Service desk: current appointments stay on the page however many finished ones came before them, and every appointment
// can be reached by page, filter or search.
// Real page, actions, day bounds and workspace query, checked against schema.graphql. React's hooks run in memory; the
// GraphQL transport, stored rows, Next and presentational components are stand-ins. No database, network or browser.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')
const { buildSchema, graphql } = require('graphql')

const schema = buildSchema(fs.readFileSync('schema.graphql', 'utf8'), { assumeValid: true })
const NOW = Date.parse('2030-03-05T17:00:00.000Z')
class Clock extends Date { constructor(...args) { super(...(args.length ? args : [NOW])) } static now() { return NOW } }
const names = new Proxy({}, { get: (_, name) => (name === '__esModule' ? true : String(name)) })
const jsx = (type, props) => ({ type, props })
const nodes = n => Array.isArray(n) ? n.flatMap(nodes) : !n?.props ? [] : typeof n.type === 'function' ? nodes(n.type(n.props)) : [n, ...nodes(n.props.actions), ...nodes(n.props.children)]
const text = n => Array.isArray(n) ? n.map(text).join('') : n?.props ? text(typeof n.type === 'function' ? n.type(n.props) : n.props.children) : typeof n === 'string' || typeof n === 'number' ? String(n) : ''

function loader(ports) {
  const cache = {}
  return function load(relative) {
    const file = ['.ts', '.tsx', '/index.ts'].map(end => relative + end).find(name => fs.existsSync(name))
    assert.ok(file, `Missing ${relative}`)
    if (cache[file]) return cache[file]
    const { outputText, diagnostics } = ts.transpileModule(fs.readFileSync(file, 'utf8'), { fileName: file, reportDiagnostics: true, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } })
    assert.equal(diagnostics.length, 0, `${file} does not parse`)
    const out = cache[file] = {}
    Function('exports', 'require', 'Date', outputText)(out, id => {
      const key = id.startsWith('@/') ? id.slice(2) : id.startsWith('.') ? path.posix.join(path.posix.dirname(file), id) : id
      if (Object.hasOwn(ports, key)) return ports[key]
      if (key.startsWith('components/') || key === 'lucide-react') return names
      assert.notEqual(key, id, `Unexpected import ${id}`)
      return load(key.replace(/\.ts$/, ''))
    }, Clock)
    return out
  }
}

const visit = (id, hours, extra = {}) => ({ id, status: 'scheduled', appointmentDate: new Date(NOW + hours * 3_600_000).toISOString(), serviceType: 'repair', customerVehicleDescription: '2024 Ford Escape', description: 'Noise', rooftop: { id: 'main' }, lead: { id: `lead-${id}`, firstName: 'Customer', lastName: id, email: null, phone: '2025550147' }, assignedTech: null, servicePackage: null, serviceOrder: null, ...extra })
const finished = count => Array.from({ length: count }, (_, i) => visit(`old-${i}`, -9000 + i, { status: i % 5 ? 'completed' : 'cancelled' }))
const repair = (id, appointment, extra = {}) => ({ id, status: 'approved', concern: 'Noise', cause: '', correction: '', payType: 'customer', authorizationStatus: 'authorized', laborOperations: [], lineItems: [], laborTotalCents: 0, partsTotalCents: 0, taxCents: 0, grandTotalCents: 0, updatedAt: new Date(NOW).toISOString(), rooftop: { id: 'main', name: 'Main' }, appointment, ...extra })

const matches = (row, where = {}) => Object.entries(where).every(([key, value]) => {
  if (key === 'AND') return value.every(part => matches(row, part))
  if (key === 'OR') return value.some(part => matches(row, part))
  if (key === 'mode') return true
  if (key === 'equals') return row === value
  if (key === 'in') return value.includes(row)
  if (row == null) return false
  if (key === 'notIn') return !value.includes(row)
  if (key === 'gte') return row >= value
  if (key === 'lt') return row < value
  if (key === 'contains') return row.toLowerCase().includes(value.toLowerCase())
  return matches(row[key] ?? null, value)
})
let flip = false
function select(rows, { where, orderBy = [], take, skip = 0 }) {
  assert.ok(take >= 0 && take <= 201, 'every list is bounded')
  // A database may return tied rows in any order, so each read starts from the opposite order to the last.
  flip = !flip
  const found = rows.filter(row => matches(row, where))
  if (flip) found.reverse()
  const keys = [orderBy].flat().flatMap(entry => Object.entries(entry))
  return found.sort((a, b) => { for (const [key, direction] of keys) if (a[key] !== b[key]) return (a[key] < b[key] ? -1 : 1) * (direction === 'desc' ? -1 : 1); return 0 }).slice(skip, skip + take)
}

async function desk(rows, orders = [], timezone = 'UTC') {
  const state = { offline: false, held: null }, cells = []
  let index = 0
  const { fixedOpsWorkspace } = loader({
    'features/keystone/access': { permissions: { canManageService: () => true } }, 'features/keystone/tenancy': { rooftopPermissionAccessFilter: () => true },
    'features/keystone/lifecycle/dealPricing': {}, 'features/keystone/lifecycle/dealFinanceEvidence': {},
    'features/keystone/mutations/operatorProjections': { operatorDateFields: row => row, serviceOrderResult: row => row },
  })('features/keystone/mutations/operatorWorkspaces')
  const none = { findMany: async () => [] }
  const query = new Proxy({ ServiceOrder: { findMany: async args => select(orders, args) }, ServiceAppointment: { findMany: async args => select(rows, args) }, Rooftop: { findMany: async () => [{ id: 'main', name: 'Main' }] } }, { get: (lists, name) => lists[name] ?? none })
  const rootValue = {
    fixedOpsWorkspace: args => fixedOpsWorkspace(null, args, { session: { itemId: 'advisor' }, query }),
    serviceAppointments: args => select(rows, args), serviceAppointmentsCount: ({ where }) => rows.filter(row => matches(row, where)).length,
    storefrontProfile: { timezone },
  }
  const keystoneClient = async (source, variableValues) => {
    if (state.offline && /serviceAppointments|fixedOpsWorkspace/.test(source)) return { success: false, error: 'Connection lost' }
    const result = await graphql({ schema, source, rootValue, variableValues })
    if (result.errors) return { success: false, error: result.errors[0].message }
    const reply = { success: true, data: JSON.parse(JSON.stringify(result.data)) }
    if (state.held) await new Promise(resolve => state.held.push(resolve))
    return reply
  }
  const React = {
    useState(initial) { const cell = cells[index++] ??= { value: typeof initial === 'function' ? initial() : initial }; return [cell.value, next => { cell.value = typeof next === 'function' ? next(cell.value) : next }] },
    useRef(current) { return cells[index++] ??= { current } },
    useMemo(make, deps) { const cell = cells[index++] ??= {}; if (!cell.deps || deps.some((value, i) => !Object.is(value, cell.deps[i]))) Object.assign(cell, { deps, value: make() }); return cell.value },
  }
  const load = loader({
    react: React, 'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'fragment' }, 'next/link': { __esModule: true, default: 'a' }, 'next/navigation': { useRouter: () => ({ push() {} }) }, 'next/cache': { revalidatePath() {} },
    'features/dashboard/lib/keystoneClient': { keystoneClient }, 'features/platform/lib/operatorCommandClient': {}, 'features/dashboard/lib/config': { basePath: '/dashboard' },
    'features/dashboard/components/PageContainer': { PageContainer: ({ header, children }) => jsx('main', { children: [header, children] }) },
    'features/platform/components/desk': names, 'features/platform/components/OperatorActionDialog': names,
  })
  const page = await load('features/platform/service/screens/ServiceAdvisorPage').ServiceAdvisorPage()
  const view = () => { index = 0; return nodes(page.type(page.props)) }
  const section = id => nodes(view().find(n => n.type === 'DeskSection' && n.props.id === id))
  const ids = id => section(id).filter(n => n.type === 'a' && /\/appointments\//.test(n.props.href)).map(n => n.props.href.split('/').pop())
  const settle = async () => { for (let i = 0; i < 30; i++) await new Promise(resolve => setImmediate(resolve)) }
  const press = async (list, label) => { const pill = list.find(n => n.type === 'Pill' && text(n).trim() === label); assert.ok(pill, `${label} is offered`); assert.ok(!pill.props.disabled, `${label} is enabled`); pill.props.onClick(); await settle() }
  const filters = () => section('service-appointments').find(n => n.type === 'Segmented').props
  const search = () => view().find(n => n.type === 'Input' && n.props['aria-label'] === 'Search service records').props
  return {
    state, settle, listed: () => ids('service-appointments'), lane: () => ids('service-today'), said: id => text(section(id)[0]), notices: () => view().filter(n => n.type === 'Notice').map(text).join(' | '),
    count: name => filters().options.find(option => option.value === name).count, total: () => section('service-appointments')[0].props.count,
    filter: async value => { filters().onChange(value); await settle() }, search: async value => { search().onChange({ target: { value } }); await settle() },
    sort: async value => { view().find(n => n.type === 'Select').props.onValueChange(value); await settle() },
    press: label => press(section('service-appointments'), label), refresh: () => press(view(), 'Refresh'), retry: () => press(view(), 'Retry'), offers: label => section('service-appointments').some(n => n.type === 'Pill' && text(n) === label && !n.props.disabled),
    async walk() { const all = [this.listed()]; while (this.offers('Next')) { await this.press('Next'); all.push(this.listed()) } return all },
  }
}

test('a new appointment is on today\'s lane and the open list behind 250 finished ones, which all stay reachable', async () => {
  const ui = await desk([...finished(250), visit('new', 1)])
  assert.deepEqual([ui.lane(), ui.listed(), ui.count('open'), ui.count('today'), ui.count('all')], [['new'], ['new'], 1, 1, 251])
  await ui.filter('all')
  const pages = await ui.walk()
  assert.deepEqual(pages.map(page => page.length), [100, 100, 51])
  assert.equal(new Set(pages.flat()).size, 251)
})

test('appointments booked for the same time are each listed once across pages, and going back shows the same page', async () => {
  const ui = await desk(Array.from({ length: 230 }, (_, i) => visit(`same-${i}`, 2)))
  const pages = await ui.walk()
  assert.equal(new Set(pages.flat()).size, 230)
  await ui.press('Previous')
  assert.deepEqual(ui.listed(), pages[1])
})

test('filters, their counts and search cover every appointment and start at the first page', async () => {
  const waiting = visit('waiting', 5000, { status: 'waiting-parts' }), jane = visit('jane', 6000, { lead: { id: 'l', firstName: 'Jane', lastName: 'Doe', email: null, phone: '2025550199' }, customerVehicleDescription: '2021 Honda Civic' })
  const ui = await desk([...finished(250), ...Array.from({ length: 120 }, (_, i) => visit(`open-${i}`, 48 + i)), waiting, jane, visit('unset', 7000, { status: null })])
  assert.deepEqual(['open', 'today', 'waiting-parts', 'all'].map(ui.count), [123, 0, 1, 373])
  await ui.press('Next')
  await ui.filter('all')
  assert.equal(ui.listed()[0], 'old-0')
  await ui.filter('waiting-parts')
  assert.deepEqual(ui.listed(), ['waiting'])
  await ui.filter('open')
  assert.equal(ui.listed()[0], 'open-0')
  for (const words of ['Jane Doe', 'honda jane', '0199']) { await ui.search(words); assert.deepEqual([ui.listed(), ui.total()], [['jane'], 1], words) }
  await ui.filter('waiting-parts')
  assert.match(ui.said('service-appointments'), /No matching appointments/)
  await ui.press('Reset filters')
  assert.equal(ui.listed()[0], 'open-0')
  await ui.sort('recent')
  assert.equal(ui.listed()[0], 'unset')
})

test('when the page being viewed empties, Refresh moves to the last page that has appointments', async () => {
  const rows = Array.from({ length: 101 }, (_, i) => visit(`open-${i}`, 48 + i)), ui = await desk(rows)
  await ui.press('Next')
  assert.deepEqual(ui.listed(), ['open-100'])
  rows[100].status = 'completed'
  await ui.refresh()
  assert.equal(ui.listed().length, 100)
  assert.equal(ui.count('open'), 100)
})

test('a slow earlier reply never replaces a newer one, and rows are not shown under a filter they were not read for', async () => {
  const ui = await desk([visit('scheduled', 48), visit('waiting', 49, { status: 'waiting-parts' }), visit('done', -48, { status: 'completed' })])
  ui.state.held = []
  await ui.filter('all')
  await ui.filter('waiting-parts')
  assert.deepEqual(ui.listed(), [])
  assert.doesNotMatch(ui.said('service-appointments'), /No .*appointments/)
  // Each request asks for the time zone first, then the appointments.
  const [slowZone, fastZone] = ui.state.held.splice(0)
  fastZone(); await ui.settle(); ui.state.held.splice(0).forEach(reply => reply()); await ui.settle()
  assert.deepEqual(ui.listed(), ['waiting'])
  slowZone(); await ui.settle(); ui.state.held.splice(0).forEach(reply => reply()); await ui.settle()
  assert.deepEqual(ui.listed(), ['waiting'])
})

test('a failed read says so instead of showing an empty desk, and Retry recovers the same selection', async () => {
  const ui = await desk([visit('scheduled', 48), visit('waiting', 49, { status: 'waiting-parts' })])
  ui.state.offline = true
  await ui.filter('waiting-parts')
  assert.match(ui.notices(), /Appointments could not be loaded.*Connection lost/)
  assert.deepEqual(ui.listed(), [])
  assert.doesNotMatch(ui.said('service-appointments'), /No .*appointments/)
  ui.state.offline = false
  await ui.retry()
  assert.deepEqual([ui.listed(), ui.notices()], [['waiting'], ''])
})

test('a repair order keeps its customer and parts hold when its appointment is newer than 100 finished ones', async () => {
  const rows = [...finished(250), visit('repair', 1, { status: 'waiting-parts', serviceOrder: { id: 'order', status: 'approved', grandTotalCents: 0 } })]
  const ui = await desk(rows, [repair('order', rows.at(-1))])
  assert.match(ui.said('service-waiting'), /Parts.*Customer repair/)
  assert.match(ui.said('service-orders'), /Customer repair/)
})

test('today follows the dealership\'s own day, and a short list keeps its order with no pager', async () => {
  const day = [visit('early', -8.5), visit('late', 14.5), visit('tomorrow', 15.5), visit('yesterday', -9.5), visit('dropped', 3, { status: 'cancelled' })]
  const ui = await desk(day, [], 'America/Los_Angeles')
  assert.deepEqual([ui.lane(), ui.count('today')], [['early', 'late'], 3])
  assert.deepEqual(ui.listed(), ['yesterday', 'early', 'late', 'tomorrow'])
  assert.equal(ui.offers('Next'), false)
  assert.doesNotMatch(ui.said('service-appointments'), /Page 1/)
})
