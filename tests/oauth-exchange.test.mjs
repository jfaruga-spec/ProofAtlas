import test from 'node:test'
import assert from 'node:assert/strict'
import worker from '../auth/exchange.mjs'

const origin = 'https://jfaruga-spec.github.io'
const config = {MAP_SIGNING_SECRET:'test-map-key',GITHUB_CLIENT_ID:'example-id',GITHUB_CLIENT_SECRET:'fixture-private-value'}
const grant = {code:'temporary-code',verifier:'aB3~.-_'.repeat(7)}
function call({path='/exchange',method='POST',data=grant,body,headers={},env=config}={}) {
  const request = new Request('https://worker.example'+path,{
    method,
    headers:{Origin:origin,'Content-Type':'application/json',...headers},
    body:method==='POST'?body??JSON.stringify(data):undefined
  })
  return worker.fetch(request,env)
}
function noStore(response) {
  assert.equal(response.headers.get('Cache-Control'),'no-store')
  assert.equal(response.headers.get('Vary'),'Origin')
}

test('the worker exchanges the bound PKCE grant and returns only the short-lived credential',async t=>{
  const upstream=t.mock.method(globalThis,'fetch',async()=>Response.json({
    access_token:'fixture-access',expires_in:28800,refresh_token:'fixture-refresh',token_type:'bearer'
  }))
  const response=await call({headers:{'Content-Type':'application/json; charset=utf-8'}})
  assert.equal(upstream.mock.callCount(),1)
  const [url,request]=upstream.mock.calls[0].arguments
  assert.equal(url,'https://github.com/login/oauth/access_token')
  assert.equal(request.method,'POST')
  assert.equal(request.redirect,'manual')
  assert.equal(request.headers.Accept,'application/json')
  assert.deepEqual(Object.fromEntries(request.body),{
    client_id:config.GITHUB_CLIENT_ID,client_secret:config.GITHUB_CLIENT_SECRET,
    redirect_uri:origin+'/ProofAtlas/',code:grant.code,code_verifier:grant.verifier
  })
  assert.equal(response.status,200)
  noStore(response)
  assert.equal(response.headers.get('Access-Control-Allow-Origin'),origin)
  assert.deepEqual(await response.json(),{access_token:'fixture-access',expires_in:28800})
})

test('the worker also accepts GitHub responses that omit expiration',async t=>{
  t.mock.method(globalThis,'fetch',async()=>Response.json({access_token:'fixture-access',scope:'public_repo'}))
  assert.deepEqual(await (await call()).json(),{access_token:'fixture-access'})
})

test('only the configured origin may post or preflight an exchange',async t=>{
  const upstream=t.mock.method(globalThis,'fetch',()=>{throw Error('unexpected network')})
  const preflight=await call({method:'OPTIONS',headers:{'Access-Control-Request-Method':'POST'}})
  assert.equal(preflight.status,204)
  noStore(preflight)
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'),origin)
  assert.equal(preflight.headers.get('Access-Control-Allow-Methods'),'POST')
  assert.equal(preflight.headers.get('Access-Control-Allow-Headers'),'Content-Type')
  assert.equal((await call({method:'OPTIONS',headers:{'Access-Control-Request-Method':'PUT'}})).status,403)
  for (const bad of ['',origin+'.example',origin+'/ProofAtlas/','http://jfaruga-spec.github.io','null']) {
    for (const method of ['POST','OPTIONS']) {
      const response=await call({method,headers:{Origin:bad,'Access-Control-Request-Method':'POST'}})
      assert.equal(response.status,403)
      assert.equal(response.headers.has('Access-Control-Allow-Origin'),false)
      noStore(response)
    }
  }
  assert.equal(upstream.mock.callCount(),0)
})

test('invalid input, client-supplied settings and unconfigured workers make no GitHub request',async t=>{
  const upstream=t.mock.method(globalThis,'fetch',()=>{throw Error('unexpected network')})
  for (const [options,status] of [
    [{path:'/unknown'},404],[{path:'/exchange?code=private'},404],[{method:'GET'},405],
    [{headers:{'Content-Type':'text/plain'}},415],[{env:{}},503],
    [{env:{GITHUB_CLIENT_ID:'id'}},503],[{env:{GITHUB_CLIENT_SECRET:'example'}},503],
    [{body:'not-json'},400],[{body:' '.repeat(2050)+JSON.stringify(grant)},400],
    [{body:new Uint8Array([0xff])},400],[{data:null},400],[{data:[]},400],
    [{data:{...grant,redirect_uri:'https://example.com/'}},400],
    [{data:{...grant,client_id:'other'}},400],
    [{data:{...grant,code:'bad value'}},400],[{data:{...grant,code:'a'.repeat(513)}},400],
    [{data:{...grant,code:5}},400],[{data:{code:grant.code}},400],
    [{data:{...grant,verifier:'a'.repeat(42)}},400],[{data:{...grant,verifier:'a'.repeat(129)}},400],
    [{data:{...grant,verifier:'='.repeat(64)}},400]
  ]) {
    const response=await call(options)
    assert.equal(response.status,status)
    noStore(response)
    assert.ok(!(await response.text()).includes(config.GITHUB_CLIENT_SECRET))
  }
  assert.equal(upstream.mock.callCount(),0)
})

test('OAuth errors, invalid GitHub responses and network errors never leak details',async t=>{
  const privateValue=config.GITHUB_CLIENT_SECRET
  const fixtures=[
    [()=>Response.json({error:'bad_verification_code',error_description:privateValue}),400],
    [()=>new Response(privateValue,{status:500}),502],
    [()=>new Response(privateValue),502],
    [()=>Response.json({access_token:privateValue,expires_in:0}),502],
    [()=>Response.json({access_token:42}),502],
    [()=>Response.json({refresh_token:privateValue}),502],
    [()=>{throw Error(privateValue)},502]
  ]
  for (const [reply,status] of fixtures) {
    const upstream=t.mock.method(globalThis,'fetch',reply)
    const response=await call()
    upstream.mock.restore()
    assert.equal(response.status,status)
    noStore(response)
    assert.deepEqual(await response.json(),{error:status===400?'authorization_failed':'github_error'})
  }
})

const pairRequest = {
  nonce:'q'.repeat(43),port:51500,userId:54321,login:'example-contributor',
  model:'service/model-v2.1:42',queue:'prove',type:'standard',
  id:'aeeb4d12-4ca6-4970-8219-6ac21fd94b42'
}
const githubProfile = {type:'User',id:pairRequest.userId,login:pairRequest.login}
const authorization = 'Bearer ghu_fixture_user_token'
function pair(request=pairRequest,options={}) {
  return call({path:'/pair',headers:{Authorization:authorization},data:{request},...options})
}
function verify(ticket,env=config) {
  return worker.fetch(new Request('https://worker.example/verify-pair',{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ticket})
  }),env)
}

test('the trusted site pairs using its GitHub App identity, the CLI verifies without a credential',async t=>{
  const upstream=t.mock.method(globalThis,'fetch',async()=>Response.json(githubProfile))
  const preflight=await call({path:'/pair',method:'OPTIONS',headers:{'Access-Control-Request-Method':'POST'}})
  assert.equal(preflight.status,204)
  assert.match(preflight.headers.get('Access-Control-Allow-Headers'),/Authorization/)
  const start=Date.now()
  const response=await pair()
  assert.equal(response.status,200)
  noStore(response)
  assert.equal(response.headers.get('Access-Control-Allow-Origin'),origin)
  const [url,options]=upstream.mock.calls[0].arguments
  assert.equal(url,'https://api.github.com/user')
  assert.equal(options.headers.Authorization,authorization)
  assert.equal(options.redirect,'manual')
  const body=await response.json()
  assert.deepEqual(Object.keys(body),['ticket'])
  const {ticket}=body
  assert.match(ticket,/^[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]{43}$/)
  const decoded=JSON.parse(Buffer.from(ticket.split('.')[0],'base64url'))
  assert.deepEqual(decoded.request,pairRequest)
  assert.deepEqual(Object.keys(decoded).sort(),['expiresAt','request'])
  assert.ok(decoded.expiresAt>=start+7200000 && decoded.expiresAt<=Date.now()+7200000)
  const verified=await verify(ticket)
  noStore(verified)
  assert.equal(verified.status,200)
  assert.equal(verified.headers.has('Access-Control-Allow-Origin'),false)
  assert.deepEqual(await verified.json(),decoded)
  assert.equal(upstream.mock.callCount(),1)
})

test('only signed, unexpired tickets with the original task and nonce are accepted',async t=>{
  t.mock.method(globalThis,'fetch',async()=>Response.json(githubProfile))
  const {ticket}=await (await pair()).json()
  const [encoded,signature]=ticket.split('.')
  const payload=JSON.parse(Buffer.from(encoded,'base64url'))
  const tampered=Buffer.from(JSON.stringify({...payload,request:{...pairRequest,queue:'creator'}})).toString('base64url')
  const fakeSignature=(signature[0]==='a'?'b':'a')+signature.slice(1)
  for (const value of ['not-a-ticket',null,{},ticket+'.more',tampered+'.'+signature,encoded+'.'+fakeSignature]) {
    const response=await verify(value)
    assert.equal(response.status,401)
    noStore(response)
    assert.deepEqual(await response.json(),{error:'invalid_ticket'})
  }
  assert.equal((await verify(ticket,{GITHUB_CLIENT_SECRET:'different'})).status,401)
  assert.equal((await verify(ticket,{})).status,503)
  assert.equal((await call({path:'/verify-pair',headers:{Origin:'https://example.net'},data:{ticket}})).status,403)
  t.mock.method(Date,'now',()=>payload.expiresAt)
  assert.equal((await verify(ticket)).status,401)
})

test('invalid pair fields, missing credentials and other origins fail before contacting GitHub',async t=>{
  const upstream=t.mock.method(globalThis,'fetch',()=>{throw Error('unexpected network')})
  assert.equal((await pair(pairRequest,{headers:{Origin:'null',Authorization:authorization}})).status,403)
  assert.equal((await pair(pairRequest,{headers:{}})).status,401)
  assert.equal((await pair(pairRequest,{headers:{Authorization:'Bearer gho_fixture'}})).status,401)
  assert.equal((await pair(pairRequest,{data:{request:pairRequest,extra:1}})).status,400)
  const {id,...missingId}=pairRequest
  assert.equal((await pair(missingId)).status,400)
  for (const entry of [
    {nonce:'a'.repeat(42)}, {nonce:'='.repeat(43)}, {nonce:'q'.repeat(44)},
    {port:1023},{port:65536},{port:1.2e3+.5},{port:'51500'},
    {userId:'54321'},{userId:0},{userId:3.14},{login:'-login'},{login:'x--y'},{login:'x-'},
    {login:'x'.repeat(40)},{login:'user@example.com'},{model:'model id'},{model:'x'.repeat(101)},
    {queue:'unknown'},{type:'unknown'},{queue:'english',type:'research'},{id:'12'},{id:1},
    {queue:'mapreview',type:'',id:'235'},{queue:'mapreview',type:'',id:''},{queue:'mapreview',type:'',id},
    {queue:'design',type:'research'},{queue:'calculate',type:'computational'},{queue:'search',type:'standard'},
    {extra:'rejected'}
  ]) assert.equal((await pair({...pairRequest,...entry})).status,400)
  assert.equal(upstream.mock.callCount(),0)
})

test('each queue can pair with its permitted selectors',async t=>{
  t.mock.method(globalThis,'fetch',async()=>Response.json(githubProfile))
  for (const queue of ['prove','search','calculate','english','creator','design','mapmaker','checkstatement','checkproof','librarian']) {
    const options={queue,type:'',id:'',port:1024}
    assert.equal((await pair({...pairRequest,...options})).status,200)
    options.id=pairRequest.id
    options.port=65535
    if (queue==='checkproof') options.type='research'
    if (queue==='checkstatement') options.type='computational'
    assert.equal((await pair({...pairRequest,...options})).status,200)
  }
})

test('invalid GitHub profiles and upstream errors cannot issue a ticket or echo credentials',async t=>{
  for (const [result,status] of [
    [()=>Response.json({...githubProfile,id:1}),403],
    [()=>Response.json({...githubProfile,login:'other'}),403],
    [()=>Response.json({...githubProfile,type:'Bot'}),403],
    [()=>new Response(authorization,{status:401}),401],
    [()=>new Response(authorization,{status:500}),502],
    [()=>{throw Error(authorization)},502]
  ]) {
    const upstream=t.mock.method(globalThis,'fetch',result)
    const response=await pair()
    upstream.mock.restore()
    assert.equal(response.status,status)
    noStore(response)
    const body=await response.json()
    assert.deepEqual(Object.keys(body),['error'])
    assert.ok(!body.error.includes(authorization))
  }
})

const mapTarget = {id:pairRequest.id,issue:123,digest:'0123456789abcdef'.repeat(4)}
const mapQueues = ['creator','design','mapmaker']
const mapRequest = {...pairRequest,queue:'mapmaker',type:''}
function postSigned(path,body,env=config) {
  return worker.fetch(new Request('https://worker.example'+path,{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)
  }),env)
}
const attest = (ticket,changes={})=>postSigned('/attest-map',{ticket,...mapTarget,...changes})
const verifyMap = (attestation,env)=>postSigned('/verify-map',{attestation},env)

test('map-related queues reject manual identities and placeholders before contacting GitHub',async t=>{
  const upstream=t.mock.method(globalThis,'fetch',()=>{throw Error('unexpected network')})
  for (const queue of mapQueues) {
    for (const model of ['human','MANUAL','Person','YOUR_MODEL_ID','---']) {
      assert.equal((await pair({...mapRequest,queue,model})).status,400)
    }
  }
  assert.equal(upstream.mock.callCount(),0)
})

test('paired map agents receive durable, public signatures bound to the task, author, issue and digest',async t=>{
  const upstream=t.mock.method(globalThis,'fetch',async()=>Response.json(githubProfile))
  const {userId,login,model}=mapRequest
  for (const queue of mapQueues) {
    for (const id of [mapRequest.id,'']) {
      const {ticket}=await (await pair({...mapRequest,queue,id})).json()
      const start=Date.now()
      const response=await attest(ticket)
      assert.equal(response.status,200)
      noStore(response)
      assert.equal(response.headers.has('Access-Control-Allow-Origin'),false)
      const data=await response.json()
      assert.deepEqual(Object.keys(data),['attestation'])
      const {attestation}=data
      assert.match(attestation,/^[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]{43}$/)
      const payload=JSON.parse(Buffer.from(attestation.split('.')[0],'base64url'))
      assert.ok(payload.issuedAt>=start && payload.issuedAt<=Date.now())
      assert.deepEqual(payload,{userId,login,model,queue,...mapTarget,issuedAt:payload.issuedAt})
      const check=await verifyMap(attestation)
      noStore(check)
      assert.equal(check.status,200)
      assert.deepEqual(await check.json(),payload)
    }
  }
  assert.equal(upstream.mock.callCount(),mapQueues.length*2)
})

test('map attestations cannot be used for pairing and only active map tickets can authorize edits',async t=>{
  t.mock.method(globalThis,'fetch',async()=>Response.json(githubProfile))
  for (const queue of ['prove','search','calculate','english','librarian','checkproof','checkstatement']) {
    const {ticket}=await (await pair({...mapRequest,queue})).json()
    assert.equal((await attest(ticket)).status,403)
  }
  const {ticket}=await (await pair(mapRequest)).json()
  assert.equal((await attest(ticket,{id:'00000000-0000-0000-0000-000000000001'})).status,403)
  const {attestation}=await (await attest(ticket)).json()
  assert.equal((await verify(attestation)).status,401)
  assert.equal((await attest(attestation)).status,401)
  assert.equal((await verifyMap(ticket)).status,401)
  const {expiresAt}=await (await verify(ticket)).json()
  t.mock.method(Date,'now',()=>expiresAt+86400000)
  assert.equal((await attest(ticket)).status,401)
  assert.equal((await verifyMap(attestation)).status,200)
})

test('map endpoints reject malformed targets, extra fields, hostile origins, key rotation and tampering',async t=>{
  t.mock.method(globalThis,'fetch',async()=>Response.json(githubProfile))
  const {ticket}=await (await pair(mapRequest)).json()
  for (const change of [
    {id:''},{id:'123'},{id:[mapRequest.id]},{id:undefined},{issue:0},{issue:-1},{issue:1.5},
    {issue:2**53},{issue:'123'},{digest:'a'.repeat(63)},{digest:'B'.repeat(64)},{digest:[mapTarget.digest]},
    {digest:'g'.repeat(64)},{userId:1},{queue:'creator'},{issuedAt:1},{ticket:undefined}
  ]) assert.equal((await attest(ticket,change)).status,400)
  assert.equal((await attest('bad-ticket')).status,401)
  const {attestation}=await (await attest(ticket)).json()
  assert.equal((await postSigned('/verify-map',{attestation,extra:true})).status,400)
  for (const path of ['/attest-map','/verify-map']) {
    assert.equal((await call({path,headers:{Origin:'https://example.net'}})).status,403)
    assert.equal((await postSigned(path,{},{})).status,503)
  }
  const [encoded,signature]=attestation.split('.')
  const payload=JSON.parse(Buffer.from(encoded,'base64url'))
  const modified=Buffer.from(JSON.stringify({...payload,digest:'f'.repeat(64)})).toString('base64url')
  for (const token of ['malformed',null,{},attestation+'.extra',modified+'.'+signature]) {
    const response=await verifyMap(token)
    assert.equal(response.status,401)
    noStore(response)
    assert.deepEqual(await response.json(),{error:'invalid_attestation'})
  }
  assert.equal((await verifyMap(attestation,{...config,GITHUB_CLIENT_SECRET:'different'})).status,200)
  assert.equal((await verifyMap(attestation,{...config,MAP_SIGNING_SECRET:'different'})).status,401)
})
