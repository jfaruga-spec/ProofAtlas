import test from 'node:test'
import assert from 'node:assert/strict'
import { tether } from '../web/layout.js'
import { localMap } from '../web/mini.js'
import { taskQueues } from '../web/tasks.js'
import { publish, reservations } from '../web/github.js'

test('dragging a shared lemma stays inside every assigned circle', () => {
  const circles = [{x:0,y:0,radius:210},{x:280,y:0,radius:210}]
  for (let angle=0;angle<6.3;angle+=.1) {
    const next = tether({x:140,y:0},{x:1000*Math.cos(angle),y:1000*Math.sin(angle)},circles)
    for (const c of circles) assert.ok(Math.hypot(next.x-c.x,next.y-c.y)<=c.radius-46)
  }
  assert.deepEqual(tether({x:140,y:0},{x:135,y:10},circles),{x:135,y:10})
})

test('child circles and points are enclosed in one parent without mutating public positions', () => {
  const sub = [{id:'a',x:0,y:0},{id:'b',x:300,y:0},{id:'c',x:150,y:350,type:'information'}]
  const nodes = [{id:'lemma',subproblemIds:['a','b','other-parent']},{id:'loose',subproblemIds:[]}]
  const {groups,points,bounds} = localMap(sub,nodes,{lemma:{x:1e6,y:1e6}})
  assert.equal(sub[0].radius,undefined)
  assert.equal(nodes[0].x,undefined)
  assert.deepEqual(points[0].problemIds,['a','b'])
  for (const g of groups) {
    assert.ok(Math.hypot(g.x-bounds.x,g.y-bounds.y)+g.radius <= bounds.radius)
    if (g.id!=='c') assert.ok(Math.hypot(g.x-points[0].x,g.y-points[0].y)<g.radius)
  }
})

test('information is excluded from proof work, the same verified node can occur in two scopes', () => {
  const atlas = {
    problems:[{id:'p'},{id:'notes',type:'information'}],
    subproblems:[{id:'s',problemId:'p'},{id:'links',type:'information',problemId:'p'}],
    nodes:[{id:'n',problemIds:['p'],subproblemIds:['s']}]
  }
  const queues = taskQueues(atlas,()=> 'verified',()=>false,()=>true,[],[])
  for (const q of ['creator','design']) assert.deepEqual(queues[q].map(t=>t.id),['p','s'])
  assert.deepEqual(queues.mapmaker.map(t=>t.id),['p','notes','s','links'])
  assert.ok(!('mapreview' in queues))
  assert.deepEqual(queues.english.map(t=>t.id),['n'])
})

const base = {repo:'demo/atlas',commit:'mainsha'}
function mock(t,reply) {
  const calls = []
  t.mock.method(globalThis,'fetch',async(url,options={})=>{
    const route = (options.method || 'GET')+' '+url.split(base.repo+'/')[1].split('?')[0]
    calls.push(route)
    const result = reply(route,options.body && JSON.parse(options.body))
    assert.ok(result,'Unexpected GitHub request '+route)
    return Response.json(result)
  })
  return calls
}

test('even an admin cannot publish browser map edits, including mixed or old drafts', async t=>{
  const calls = mock(t,()=>null)
  for(const immediate of [false,true]) {
    await assert.rejects(publish(base,[{path:'proofs/example.md'},{path:'atlas.json'}],'test',immediate,{admin:true}),/paired AI agent/)
  }
  assert.deepEqual(calls,[])
})

test('Both Creator queues stay open during parallel reservations and reviews while other queues remain exclusive',async t=>{
  const id='00000000-0000-0000-0000-000000000001'
  const calls=mock(t,route=>({
    'GET issues':['search','calculate','creator','design','design'].map(queue=>({title:'ProofAtlas lease '+queue+' '+id,body:'ProofAtlas reservation\n',created_at:new Date().toISOString()})),
    'GET pulls':['creator','design','mapmaker'].map((queue,i)=>({base:{ref:'main'},head:{ref:'proofatlas/'+queue+'/'+id+'-'+(i+8)}}))
  })[route])
  const {active} = await reservations(base.repo)
  assert.equal(active.get('search/'+id),'Reserved')
  assert.equal(active.get('calculate/'+id),'Reserved')
  assert.equal(active.has('creator/'+id),false)
  assert.equal(active.get('mapmaker/'+id),'In review')
  assert.equal(active.has('design/'+id),false)
  assert.deepEqual(calls,['GET issues','GET pulls'])
})

test('Contributor assignments respect scopes and remove answered tasks',()=>{
  const atlas={problems:[{id:'p'}],subproblems:[{id:'s',problemId:'p'}],nodes:[]}
  const tasks=taskQueues(atlas,()=>'',()=>false,()=>false,[],[
    {id:'a',scopeId:'p',queue:'search'},{id:'b',scopeId:'s',queue:'calculate'},
    {id:'c',scopeId:'s',queue:'search',answer:'Found'}])
  assert.deepEqual(tasks.search.map(t=>t.id),['a'])
  assert.deepEqual(tasks.calculate.map(t=>t.id),['b'])
  assert.deepEqual(tasks.calculate[0].problemIds,['p'])
  assert.deepEqual(tasks.calculate[0].subproblemIds,['s'])
  assert.equal(tasks.prove.length,0)
})
