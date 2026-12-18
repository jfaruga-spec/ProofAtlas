import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {settings,beginLogin,receiveLogin,pairing,authorizeComputer} from '../web/oauth.js'

const base = 'https://jfaruga-spec.github.io/ProofAtlas'
const oauth = {clientId:'Iv23mockclientid',exchange:'https://test.demo.workers.dev/exchange'}
const config = settings({base,oauth})
async function login() {
  let value
  const store = {
    getItem:()=>value,
    setItem:(_,data)=>{value=data},
    removeItem:()=>{value=null}
  }
  const redirect = new URL(await beginLogin(config,'#tasks','prove',store))
  const state = redirect.searchParams.get('state')
  return {redirect,store,callback:new URL(base+'/?code=one-time&state='+state)}
}

test('GitHub sign-in is bound to the callback, a single-use state and a PKCE challenge', async()=>{
  const {redirect,store,callback} = await login()
  assert.equal(redirect.origin+redirect.pathname,'https://github.com/login/oauth/authorize')
  assert.equal(redirect.searchParams.get('redirect_uri'),base+'/')
  assert.equal(redirect.searchParams.get('code_challenge_method'),'S256')
  const result = receiveLogin(config,callback,store)
  assert.equal(result.hash,'#tasks')
  assert.equal(result.queue,'prove')
  assert.equal(result.code,'one-time')
  assert.equal(createHash('sha256').update(result.verifier).digest('base64url'),redirect.searchParams.get('code_challenge'))
  assert.ok(!redirect.href.includes(result.verifier))
  assert.ok(receiveLogin(config,callback,store).error)
  assert.equal(receiveLogin(config,new URL(base+'/'),store),null)
})

test('Untrusted callbacks, cancellation, stale challenges and ambiguous query strings fail closed',async()=>{
  for (const change of [
    url=>url.searchParams.set('state','another'),
    url=>url.searchParams.append('state','another'),
    url=>url.searchParams.append('code','second'),
    url=>url.searchParams.set('error','access_denied'),
    url=>{url.pathname='/'},
    url=>{url.hostname='attacker.test'},
    (_,store)=>store.setItem('',JSON.stringify({...JSON.parse(store.getItem()),issuedAt:1}))
  ]) {
    const {store,callback}=await login()
    change(callback,store)
    const result=receiveLogin(config,callback,store)
    assert.ok(result.error)
    assert.ok(!result.verifier && !result.code)
  }
  for(const exchange of ['https://example.test/exchange',oauth.exchange+'?go=evil',oauth.exchange.replace('https','http')]){
    assert.equal(settings({base,oauth:{...oauth,exchange}}),null)
  }
})

test('Local consent returns only a signed ticket to loopback',async t=>{
  const data = {nonce:'a'.repeat(43),port:50300,userId:2,login:'alice',model:'test',queue:'prove',type:'',id:''}
  const link = req=>'#pair/'+Buffer.from(JSON.stringify(req)).toString('base64url')
  const read = req=>pairing(link(req),{prove:{}})
  assert.deepEqual(read(data),data)
  for(const bad of [{queue:'constructor'},{port:22},{port:'443'},{userId:0},{nonce:'x'},{model:'<b>'},{id:'invalid'},{type:'unknown'}]) {
    assert.equal(read({...data,...bad}),null)
  }
  t.mock.method(globalThis,'fetch',async (url,init)=>{
    assert.equal(url.href,'https://test.demo.workers.dev/pair')
    assert.equal(init.headers.Authorization,'Bearer ghu_test')
    assert.deepEqual(JSON.parse(init.body),{request:data})
    assert.equal(init.redirect,'error')
    return Response.json({ticket:'signed.value'})
  })
  assert.equal(await authorizeComputer(config,'ghu_test',data),'http://127.0.0.1:50300/approve#signed.value')
})
