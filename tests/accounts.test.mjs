import test from 'node:test'
import assert from 'node:assert/strict'
import {connectAccount, immediateProof, needsProposal, publish} from '../web/github.js'

const repo='example/atlas', owner={type:'User',id:101,login:'admin'}
const member={type:'User',id:102,login:'member'}
const before={repo,commit:'start',atlas:{nodes:[],categories:[],problems:[]}}
const node={id:'12132073-c5da-4309-aaea-8fc13da6b11b',kind:'lemma',engine:'lean'}
const draft={...before,atlas:{...before.atlas,nodes:[node]}}
const tree=[{path:'atlas.json'},{path:'proofs/'+node.id+'.lean',content:'theorem t : True := by trivial'}]

function api(t,user,head='submission') {
  const calls=[]
  t.mock.method(globalThis,'fetch',(url,options)=>{
    assert.equal(options.headers.Authorization,'Bearer test')
    assert.equal(options.redirect,'error')
    const key=(options.method || 'GET')+' '+url.replace('https://api.github.com','').replace('/repos/'+repo,'')
    calls.push(key)
    const result={
      'GET /user':user,'GET ':{owner,permissions:{push:true}},
      'GET /git/ref/heads/main':{object:{sha:before.commit}},'GET /git/commits/start':{tree:{sha:'root'}},
      'POST /git/trees':{sha:'next'},'POST /git/commits':{sha:'submission'},'POST /git/refs':{},
      'POST /pulls':{number:8,user,head:{sha:head}},
      'PUT /pulls/8/merge':{merged:true,sha:'finished'}
    }[key]
    if (key==='PUT /pulls/8/merge') assert.equal(JSON.parse(options.body).sha,'submission')
    assert.ok(result,'Unexpected GitHub request '+key)
    return Response.json(result)
  })
  return calls
}
test('matching a display name does not confer administrator access',async t=>{
  const calls=api(t,{...member,login:owner.login})
  const account=await connectAccount(repo,'test')
  assert.equal(account.admin,false)
  assert.equal(immediateProof(before,draft,tree,account),false)
  await assert.rejects(publish(before,tree,'test',true,{...owner,admin:true}),/Only the repository owner/)
  assert.ok(calls.every(call=>call.startsWith('GET ')))
})
test('proof-only submission by a member is always a proposal',async t=>{
  const calls=api(t,member)
  assert.equal(needsProposal(tree.slice(1)),true)
  const result=await publish(before,tree.slice(1),'test',false,member)
  assert.equal(result.number,8)
  assert.equal(calls.at(-1),'POST /pulls')
})
test('a completed owner proof can go straight to formal verification with a pinned head',async t=>{
  const calls=api(t,owner)
  const account=await connectAccount(repo,'test')
  assert.equal(immediateProof(before,draft,tree,account),true)
  assert.equal(immediateProof(before,draft,[tree[0]],account),false)
  assert.equal(immediateProof(before,{atlas:{...draft.atlas,problems:[{}]}},tree,account),false)
  assert.equal(await publish(before,tree,'test',true,account),'finished')
  assert.equal(calls.at(-1),'PUT /pulls/8/merge')
})
test('a changed head cannot inherit the owner action',async t=>{
  const calls=api(t,owner,'changed')
  await assert.rejects(publish(before,tree,'test',true,owner),/revision changed/)
  assert.equal(calls.at(-1),'POST /pulls')
})
