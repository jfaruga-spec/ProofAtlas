import test from 'node:test'
import assert from 'node:assert/strict'
import worker from '../auth/exchange.mjs'
import {mapAttestation, verifyMapChange} from '../scripts/agent-map.mjs'
import {validateAssignment, validateAnswer, readAssignments} from '../scripts/assignments.mjs'
import {mkdtempSync,writeFileSync,mkdirSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

const id='036fd597-5c0d-4eca-ab4a-750555b3e3ec'
const user={id:79,login:'alice',type:'User'}
const issue=23
const env={GITHUB_CLIENT_SECRET:'fixture-only',MAP_SIGNING_SECRET:'other-test-key'}
test('the public map check binds a paired agent to one file, lease, account and task',async t=>{
  t.mock.method(globalThis,'fetch',async(url,params)=>{
    if (url==='https://api.github.com/user') return Response.json(user)
    return worker.fetch(new Request(url,params),env)
  })
  for (const queue of ['mapmaker','creator','design']) {
    const model='example-model'
    const request={queue,id,userId:user.id,login:user.login,model,type:'',nonce:'n'.repeat(43),port:53000}
    const result=await worker.fetch(new Request('https://worker.test/pair',{method:'POST',
      headers:{'Content-Type':'application/json',Origin:'https://jfaruga-spec.github.io',Authorization:'Bearer ghu_fixture'},
      body:JSON.stringify({request})}),env)
    const {ticket}=await result.json()
    const content='{"problems":[]}\n'
    const payload={...request,issue,content,ticket}
    const body=await mapAttestation(payload)
    assert.ok(!body.includes(ticket))
    const pr={user,body,head:{ref:'proofatlas/'+queue+'/'+id+'-'+issue},base:{ref:'main'}}
    const reservation={number:issue,title:'ProofAtlas lease '+queue+' '+id,body:'ProofAtlas reservation\nModel: '+model,
      user,created_at:new Date(Date.now()-1000).toISOString()}
    const input={pr,issues:[reservation],content,fileCount:1}
    const verified=await verifyMapChange(input)
    assert.equal(verified.userId,user.id)
    for (const change of [{fileCount:2},{pr:null},{issues:[]},{content:content+' '},
      {pr:{...pr,body:''}},{pr:{...pr,body:body+'x'}},{pr:{...pr,user:{...user,id:18}}},
      {pr:{...pr,head:{ref:'unrelated'}}},{issues:[{...reservation,created_at:'2000-01-01'}]}]) {
      await assert.rejects(verifyMapChange({...input,...change}))
    }
    await assert.rejects(mapAttestation({...payload,queue:'prove'}))
    await assert.rejects(mapAttestation({...payload,login:'other'}))
  }
})

test('Search and Calculate reports stay attached to their assignment without becoming proof nodes',t=>{
  const dir=mkdtempSync(join(tmpdir(),'atlas-assignments-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const atlas={problems:[{id},{id:'info',type:'information'}],subproblems:[],categories:[],nodes:[]}
  const job={id:'11111111-2222-3333-4444-555555555555',scopeId:id,queue:'search',title:'Prior work',statement:'Find references.'}
  assert.throws(()=>validateAssignment({...job,scopeId:'info'},atlas,job.id))
  assert.throws(()=>validateAssignment({...job,queue:'prove'},atlas,job.id))
  assert.throws(()=>validateAnswer('Unsupported claim',job))
  assert.throws(()=>validateAnswer('## Method\n\n## Result\n42',{queue:'calculate'}))
  validateAnswer('## Method\nEnumerate all cases\n## Result\n42',{queue:'calculate'})
  for (const path of ['assignments','answers']) mkdirSync(join(dir,path))
  writeFileSync(join(dir,'assignments',job.id+'.json'),JSON.stringify(job))
  assert.deepEqual(readAssignments(atlas,dir),[job])
  const answer='Why this helps\nhttps://example.com/paper'
  writeFileSync(join(dir,'answers',job.id+'.md'),answer)
  assert.deepEqual(readAssignments(atlas,dir),[{...job,answer}])
  assert.deepEqual(atlas.nodes,[])
})
