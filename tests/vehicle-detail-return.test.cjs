// node --test tests/vehicle-detail-return.test.cjs
const test = require('node:test')
const assert = require('node:assert/strict')
const ts = require('typescript')
const read = file => require('node:fs').readFileSync(file,'utf8')
const screens = 'features/storefront/screens/'
const jsx = (type, props) => ({type,props})
const Link = 'link'
function compile(source, ports = {}) {
  const result = ts.transpileModule(source,{fileName:'navigation.tsx',reportDiagnostics:true,
    compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}})
  assert.deepEqual(result.diagnostics,[])
  const out = {}
  Function('exports','require',result.outputText)(out, name=>{
    if (name==='react/jsx-runtime') return {jsx,jsxs:jsx}
    assert.ok(Object.hasOwn(ports,name),name)
    return ports[name]
  })
  return out
}
// Extract only navigation JSX. Never mount forms, execute client requests or change saved vehicles.
function links(file, prefix) {
  const tree = ts.createSourceFile(file,read(screens+file),ts.ScriptTarget.Latest,true)
  const found = []
  function visit(node) {
    if (ts.isJsxElement(node) && node.openingElement.tagName.getText(tree)==='Link') {
      const href = node.openingElement.attributes.properties.find(a=>a.name?.getText(tree)==='href')
      if (href?.getText(tree).includes(prefix)) found.push(node.getText(tree))
    }
    ts.forEachChild(node,visit)
  }
  visit(tree)
  return found
}
const outbound = links('ComparePage.tsx','/inventory/')
const returns = links('VehicleDetailPageClient.tsx','/inventory')
const render = compile('export function render({vehicle,fromCompare,Link,ChevronLeft,imageUrl,VehiclePhotoPlaceholder}) {return [' + [...outbound,...returns].join(',') + ']}').render
const {VehicleDetailPage} = compile(read(screens+'VehicleDetailPage.tsx'),{
  'next/navigation':{notFound:()=>{throw Error('not found')}},
  '../lib/data/vehicle-detail':{loadVehicleDetail:async id=>({id,status:'error'})},
  './VehicleDetailPageClient':{VehicleDetailPageClient:'client'},
})
const route = compile(read('app/(storefront)/inventory/[id]/page.tsx'),{
  '@/features/storefront/screens/VehicleDetailPage':{VehicleDetailPage},
  ...Object.fromEntries(['data/storefront-business','seo','data/vehicle-detail','format'].map(key=>['@/features/storefront/lib/'+key,{}])),
}).default
const vehicle = {id:'car-1',year:2025,make:'Example',model:'One'}
const text = n => Array.isArray(n) ? n.map(text).join('') : n?.props ? text(n.props.children) : String(n ?? '')
async function back(from) {
  const page = await route({params:Promise.resolve({id:vehicle.id}),searchParams:from===undefined ? undefined : Promise.resolve({from})})
  const client = await page.type(page.props)
  assert.equal(client.props.id,vehicle.id)
  return render({...client.props,vehicle,Link}).slice(3)
}
test('three comparison entry points and two detail return links',()=>{
  assert.equal(outbound.length,3); assert.equal(returns.length,2)
})
for (const [i,label] of ['photo','title','View'].entries()) {
  test(label+' leads back to comparison, including on a detail read error',async()=>{
    const href = render({vehicle,Link})[i].props.href
    const url = new URL(href,'https://example.org')
    assert.equal(url.pathname,'/inventory/car-1')
    const [error,crumb] = await back(url.searchParams.get('from'))
    assert.equal(crumb.props.href,'/compare');assert.equal(text(crumb).trim(),'Compare vehicles')
    assert.equal(error.props.href,'/compare');assert.equal(text(error),'Back to comparison')
  })
}
for (const [label,value] of [['direct',undefined],['blank',''],['unrelated','store'],['repeated',['compare','compare']],['external','https://example.org'],['partial','compare/']]) {
  test(label+' origin retains inventory navigation',async()=>{
    const [error,crumb] = await back(value)
    assert.equal(crumb.props.href,'/inventory');assert.equal(text(crumb).trim(),'Inventory')
    assert.equal(error.props.href,'/inventory');assert.equal(text(error),'Back to inventory')
  })
}
