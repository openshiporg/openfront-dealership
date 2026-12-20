const test = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const ts = require('typescript')
const { inventoryQueryFromSearch } = require('../features/storefront/lib/data/vehicle-inventory.ts')

// Inspect the public page's controlled selects on first paint and after facets arrive.
// PlatformSelect uses exact value equality for both the trigger and checked option.
const fileName = 'features/storefront/screens/InventoryPage.tsx'
const { outputText, diagnostics } = ts.transpileModule(readFileSync(fileName, 'utf8'), {
  fileName, reportDiagnostics: true,
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
})
assert.equal(diagnostics.length, 0)

async function selections(search, loaded = true) {
  const states = [], effects = []
  let cursor = 0
  const hooks = {
    useRef: current => ({ current }),
    useEffect: effect => effects.push(effect),
    useState(initial) {
      const i = cursor++
      if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial
      return [states[i], value => { states[i] = typeof value === 'function' ? value(states[i]) : value }]
    },
  }
  const imports = {
    react: hooks, 'react/jsx-runtime': require('react/jsx-runtime'),
    'next/navigation': { useSearchParams: () => new URLSearchParams(search) }, 'lucide-react': {},
    '@/features/storefront/lib/data/graphql-client': {}, '@/features/storefront/lib/data/queries': {},
    '@/features/storefront/lib/data/vehicle-inventory': { inventoryQueryFromSearch },
    '@/features/storefront/lib/data/inventory-pagination': { INVENTORY_PAGE_SIZE: 12 },
    '@/features/storefront/lib/data/inventory-facets': {
      fetchListedInventoryOptions: async () => [],
      buildInventoryFacets: () => ({ makes: ['Ford', 'Honda'] }), facetModels: () => ['Focus', 'Fusion'],
    },
    '@/features/platform/components/PlatformSelect': { PlatformSelect: 'select' },
    '../components/Container': {}, '../components/VehicleCard': {}, '../components/inventory/InventoryCardSkeleton': {},
    '../components/StorefrontBusinessProvider': { useStorefrontBusiness: () => ({ currencyCode: 'USD' }) },
    '../lib/format': {}, '../lib/dialogAccessibility': {},
  }
  const out = {}
  Function('exports', 'require', outputText)(out, name => {
    assert.ok(Object.hasOwn(imports, name), name)
    return imports[name]
  })
  const render = () => out.InventoryPage({ initial: { items: [], totalCount: 0, search } })
  let view = render()
  if (loaded) {
    // Run only the facet read, not URL synchronization or inventory requests.
    effects[0]()
    await Promise.resolve()
    cursor = 0
    view = render()
  }
  const controls = {}
  function visit(node) {
    if (Array.isArray(node)) return node.forEach(visit)
    if (!node?.props) return
    if (node.type === 'select') controls[node.props['aria-label'] || node.props.id] = node.props
    visit(node.props.children)
  }
  visit(view)
  return controls
}

function selected(control, label) {
  const matches = control.options.filter(option => option.value === control.value)
  assert.deepEqual(matches.map(option => option.label), [label])
  assert.equal(control.options.filter(option => option.value === '').length, 1)
}

test('a leading year from home search remains selected outside the rolling 20 years', async () => {
  const controls = await selections('yearMin=1994&yearMax=1994&search=Coupe')
  selected(controls['Minimum year'], '1994')
  selected(controls['Maximum year'], '1994')
})

test('independent bounds preserve next model year and do not duplicate offered years', async () => {
  const year = new Date().getFullYear()
  const controls = await selections(`yearMin=${year}&yearMax=${year + 1}`)
  selected(controls['Minimum year'], String(year))
  selected(controls['Maximum year'], String(year + 1))
  assert.equal(controls['Minimum year'].options.length, 21)
})

test('case-insensitive URL filters still have exact selected options when facets arrive', async () => {
  const search = 'make=ford&model=FOCUS'
  for (const loaded of [false, true]) {
    const controls = await selections(search, loaded)
    selected(controls['inventory-make'], loaded ? 'Ford' : 'ford')
    selected(controls['inventory-model'], loaded ? 'Focus' : 'FOCUS')
    if (loaded) assert.equal(controls['inventory-make'].options.length, 3)
  }
})

test('partial filters and empty defaults remain selectable', async () => {
  const controls = await selections('make=For&model=Foc')
  selected(controls['inventory-make'], 'For')
  selected(controls['inventory-model'], 'Foc')
  selected(controls['Minimum year'], 'Min')
  selected(controls['Maximum year'], 'Max')
})
