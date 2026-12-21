const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const ts = require('typescript')
const gql = require('graphql')
const schema = gql.buildSchema(fs.readFileSync('schema.graphql','utf8'))
const now = Date.parse('2026-03-08T08:30:00.000Z')
function load(file, imports) {
  const output = ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},reportDiagnostics:true})
  assert.deepEqual(output.diagnostics,[])
  const api={}
  Function('exports','require','Date',output.outputText)(api,n=>imports[n],class extends Date {static now(){return now}})
  return api
}
const bounds=load('features/platform/crm/lib/leadOptions.ts',{})
const drive=(id,ms,extra={})=>({id,scheduledTime:new Date(ms).toISOString(),completed:false,noShow:false,cancelledAt:null,rooftop:'A',...extra})
const rows=[...Array.from({length:205},(_,i)=>drive('old'+i,now-86400000-i,{completed:true})),
  drive('foreign',now,{rooftop:'B'}),drive('cancelled',now,{completed:true,noShow:true,cancelledAt:'2026-03-01'}),drive('missed',now,{completed:true,noShow:true}),
  drive('due',now-1),drive('public',now,{lead:{firstName:'Jane',lastName:'Doe'},vehicle:{stockNumber:'A-42',vin:'vinTEST',year:2024,make:'Ford'}}),
  ...Array.from({length:102},(_,i)=>drive('tie'+String(101-i).padStart(3,'0'),now+1)),drive('next',Date.parse('2026-03-09T07:00:00Z'))]
function matches(row,where){return Object.entries(where||{}).every(([k,v])=>{
  if(k==='AND')return v.every(w=>matches(row,w));if(k==='OR')return v.some(w=>matches(row,w))
  if(k==='NOT')return v.every(w=>!matches(row,w))
  if(k==='equals')return row===v
  if(k==='not')return !matches(row,v)
  if(row==null)return false
  if(k==='gte')return row>=v
  if(k==='lt')return row<v
  if(k==='contains')return row.toLowerCase().includes(v.toLowerCase())
  return k==='mode'||matches(row[k],v)
})}
async function page(options,zone='America/Los_Angeles'){
  const keystoneClient=async(query,variables,opts)=>{
    assert.equal(opts.cache,'no-store')
    const doc=gql.parse(query);assert.deepEqual(gql.validate(schema,doc),[])
    const values=gql.getVariableValues(schema,doc.definitions[0].variableDefinitions,variables);assert.equal(values.errors,undefined)
    const data={}
    for(const field of doc.definitions[0].selectionSet.selections){
      const name=field.name.value,args=gql.getArgumentValues(schema.getQueryType().getFields()[name],field,values.coerced)
      const set=rows.filter(r=>r.rooftop==='A'&&matches(r,args.where))
      if(name==='testDrives'){
        for(const order of [...args.orderBy].reverse()){
          const [k,dir]=Object.entries(order)[0];set.sort((a,b)=>(a[k]<b[k]?-1:a[k]>b[k]?1:0)*(dir==='desc'?-1:1))
        }
        assert.ok(args.take>0 && args.take<=200)
      }
      data[field.alias?.value||name]=name==='testDrives'?set.slice(args.skip,args.skip+args.take):set.length
    }
    return {success:true,data}
  }
  const api=load('features/platform/test-drives/actions/index.ts',{'next/cache':{},'@/features/dashboard/lib/keystoneClient':{keystoneClient},'../../crm/lib/leadOptions':bounds,'../../lib/dealershipTimeZone':{getDealershipTimeZone:async()=>zone}})
  return api.getTestDrives(options)
}
const ids=async options=>(await page(options)).data.testDrives.map(x=>x.id)
test('public request at now survives 205 historical rows and scoped access',async()=>{const got=await ids();assert.ok(got.includes('public'));assert.equal(got[0],'public');assert.ok(!got.includes('foreign'))})
test('equal timestamps page by id without duplicates',async()=>{const all=[];for(let i=0;i<3;i++)all.push(...await ids({page:i,asOf:now}));assert.deepEqual(all,['public',...Array.from({length:102},(_,i)=>'tie'+String(i).padStart(3,'0')),'next'])})
test('recent sort, explicit all, completed and overdue',async()=>{assert.equal((await ids({sort:'recent'}))[0],'next');assert.equal((await ids({filter:'all'}))[0],'old204');assert.deepEqual(await ids({filter:'past-due'}),['due']);assert.equal((await ids({filter:'completed',page:4})).length,5)})
test('cancelled beats no-show and completed',async()=>{assert.deepEqual(await ids({filter:'cancelled'}),['cancelled']);assert.deepEqual(await ids({filter:'no-show'}),['missed'])})
test('23-hour dealership today includes closed drives, excludes next midnight',async()=>{const result=await page({filter:'today'});assert.equal(result.data.today,106);assert.equal(result.data.upcoming,104);assert.equal(result.data.deckCount,104);assert.ok(!result.data.testDrives.some(x=>x.id==='next'))})
test('search precedes page and respects explicit filter',async()=>{for(const search of ['Jane Doe','vinTEST','A-42','2024 Ford'])assert.deepEqual(await ids({filter:'all',search}),['public']);assert.deepEqual(await ids({filter:'cancelled',search:'Jane'}),[])})
test('deck pages independently of history queue and uses the same instant',async()=>{
  const first=await page({filter:'completed'}), third=await page({filter:'completed',deckPage:2,asOf:now})
  assert.deepEqual(first.data.testDrives,third.data.testDrives)
  assert.equal(third.data.deck.length,4);assert.equal(third.data.deck.at(-1).id,'tie101')
  assert.equal(first.data.deck[0].id,'due');assert.equal(first.data.deck[1].id,'public')
})
test('fall-back dealership day spans both repeated hours',()=>{
  const {start,end}=bounds.zonedDayBounds('America/Los_Angeles',Date.parse('2026-11-01T09:30:00Z'))
  assert.equal(Date.parse(end)-Date.parse(start),25*3600000)
})
test('queue request generation rejects stale fulfillment and errors',async()=>{
  const src=fs.readFileSync('features/platform/test-drives/screens/TestDriveDeskPageClient.tsx','utf8')
  const start=src.indexOf('  const loadTestDrives ='),end=src.indexOf('  const verifyLicense =',start)
  const calls=[],current={current:{filter:'upcoming',search:'',sort:'scheduled',page:2,deckPage:1}},state={}
  const load=Function('current','generation','setSelection','setLoading','setError','setDesk','getTestDrives',ts.transpile(src.slice(start,end),{target:ts.ScriptTarget.ES2022})+';return {requestPage,loadTestDrives}')(
    current,{current:0},()=>{},v=>state.loading=v,v=>state.error=v,v=>state.desk=v,opts=>new Promise((resolve,reject)=>calls.push({resolve,reject,opts})))
  const a=load.requestPage(current.current,now),b=load.requestPage({...current.current,filter:'cancelled'}),c=load.requestPage({...current.current,filter:'upcoming'})
  calls[2].resolve({success:true,data:{id:'new'}});await c
  calls[0].resolve({success:true,data:{id:'old'}});calls[1].reject(Error('old'));await Promise.all([a,b])
  assert.deepEqual(state,{loading:false,error:null,desk:{id:'new'}})
  const refresh=load.loadTestDrives();assert.equal(calls[3].opts.page,0);assert.equal(calls[3].opts.deckPage,0);assert.equal(calls[3].opts.asOf,undefined)
  calls[3].reject(Error('new'));await refresh;assert.ok(state.error);assert.equal(state.loading,false)
})
test('invalid filter or offset cannot broaden query',async()=>{for(const options of [{filter:'invalid'},{page:-1},{page:0.5},{sort:'bad'}])assert.equal((await page(options)).success,false)})
