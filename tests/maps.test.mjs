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
  for (const q of ['creator','mapmaker']) assert.deepEqual(queues[q].map(t=>t.id),['p','s'])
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
const pr = {number:51,title:'Layout',user:{login:'example'},base:{ref:'main'},head:{ref:'feature'}}
const common = {
  'GET git/ref/heads/main':{object:{sha:base.commit}},
  'GET git/commits/mainsha':{tree:{sha:'root'}},
  'POST git/trees':{sha:'updated'},'POST git/commits':{sha:'proposal'}
}
test('a map draft including other files creates one proposal and never writes main',async t=>{
  const calls = mock(t,(route,body)=>{
    if (route==='POST git/refs') {
      assert.match(body.ref,/^refs\/heads\/proofatlas\/map-edit\//)
      return {}
    }
    if (route==='POST pulls') {
      assert.equal(body.base,'main')
      return pr
    }
    return common[route]
  })
  const response = await publish(base,[{path:'proofs/example.md'},{path:'atlas.json'}],'test')
  assert.equal(response.number,51)
  assert.deepEqual(calls.slice(-2),['POST git/refs','POST pulls'])
})

test('stale map edits stop before any writes',async t=>{
  const calls = mock(t,()=>({object:{sha:'newer'}}))
  await assert.rejects(publish(base,[{path:'atlas.json'}],'test'),/main branch has changed/)
  assert.deepEqual(calls,['GET git/ref/heads/main'])
})

test('only open map PRs for main appear in the Librarian queue',async t=>{
  mock(t,route=>({
    'GET issues':[{title:'ProofAtlas lease mapreview 51',body:'ProofAtlas reservation\n',created_at:new Date().toISOString()}],
    'GET pulls':[pr,{...pr,number:52},{...pr,number:53,base:{ref:'other'}}],
    'GET pulls/51/files':[{filename:'atlas.json'}],
    'GET pulls/52/files':[{filename:'skill.md'}]
  })[route])
  const {active,reviews} = await reservations(base.repo)
  assert.deepEqual(reviews.map(item=>item.id),['51'])
  assert.equal(active.get('mapreview/51'),'Reserved')
})
