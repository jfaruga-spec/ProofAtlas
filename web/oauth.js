// The only browser-side OAuth state is a short-lived PKCE challenge and
// the workspace route. GitHub credentials stay in the current page's memory.
const key = 'proofatlas.oauth.v1'
const maxAge = 10*60*1000
const encode = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'')
const random = () => encode(crypto.getRandomValues(new Uint8Array(32)))
const digest = async text => encode(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))))

export function settings(snapshot) {
  const {clientId,exchange} = snapshot.oauth || {}
  if (!/^[\w.-]{10,80}$/.test(clientId || '') || !/^https:\/\/[a-z\d-]+\.[a-z\d-]+\.workers\.dev\/exchange$/.test(exchange || '')) return null
  return {clientId,exchange,callback:snapshot.base.replace(/\/$/,'')+'/'}
}

export async function beginLogin(config,hash,queue,storage=sessionStorage) {
  const state = random(), verifier = random()
  const url = new URL('https://github.com/login/oauth/authorize')
  url.search = new URLSearchParams({
    client_id:config.clientId,redirect_uri:config.callback,state,
    code_challenge:await digest(verifier),code_challenge_method:'S256'
  })
  storage.setItem(key,JSON.stringify({state,verifier,hash,queue,issuedAt:Date.now(),clientId:config.clientId}))
  return url.href
}

export function receiveLogin(config,url,storage) {
  const params = url.searchParams
  if (!params.has('code') && !params.has('error') && !params.has('state')) return null
  let value
  try {
    const store = storage || sessionStorage
    const raw = store.getItem(key)
    store.removeItem(key)
    value = JSON.parse(raw)
  } catch { /* Missing or unusable storage is an invalid callback. */ }
  const elapsed = Date.now()-value?.issuedAt
  if (!config || url.origin+url.pathname!==config.callback || value?.clientId!==config.clientId ||
      !Number.isFinite(elapsed) || elapsed<0 || elapsed>maxAge || !/^[\w-]{43}$/.test(value?.verifier || '') ||
      !/^[\w-]{43}$/.test(value?.state || '') || params.getAll('state').length!==1 || params.get('state')!==value.state) {
    return {error:'This sign-in link expired or belongs to a different tab. Sign in again.'}
  }
  const hash = /^#[\w/-]{1,2048}$/.test(value.hash) ? value.hash : '#map'
  const context = {hash,queue:value.queue}
  if (params.has('error')) return {...context,error:'GitHub sign-in was cancelled or denied.'}
  const code = params.get('code')
  if (params.getAll('code').length!==1 || !/^[\w.-]{1,512}$/.test(code || '')) return {...context,error:'GitHub did not provide a valid sign-in code.'}
  return {...context,code,verifier:value.verifier}
}

async function post(url,body,credential) {
  const headers = {'Content-Type':'application/json'}
  if (credential) headers.Authorization = 'Bearer '+credential
  const response = await fetch(url,{method:'POST',body:JSON.stringify(body),headers,
    redirect:'error',cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(20000)})
  if (!response.ok) throw Error('Authorization failed.')
  return response.json()
}
export async function redeem(config,attempt) {
  const data = await post(config.exchange,{code:attempt.code,verifier:attempt.verifier})
  if (!data.access_token || typeof data.access_token!=='string') throw Error('Missing GitHub session.')
  return {token:data.access_token,expiresIn:Number(data.expires_in) || 0}
}

export function pairing(hash,roles) {
  if (!/^#pair\/[\w-]{10,1700}$/.test(hash)) return null
  try {
    const request = JSON.parse(atob(hash.slice(6).replaceAll('-','+').replaceAll('_','/')))
    const {nonce,port,userId,login,model,queue,type,id} = request
    if (typeof nonce!=='string' || !/^[\w-]{43}$/.test(nonce) || !Number.isInteger(port) || port<1024 || port>65535 ||
      !Number.isSafeInteger(userId) || userId<1 || typeof login!=='string' || !/^[a-z\d-]{1,39}$/i.test(login) ||
      typeof model!=='string' || !/^[a-z\d._:/-]{1,100}$/i.test(model) || typeof queue!=='string' || !Object.hasOwn(roles,queue) ||
      (type && !['prove','checkstatement','checkproof'].includes(queue)) ||
      !['','computational','standard','research'].includes(type) || typeof id!=='string' ||
      (['creator','design','mapmaker'].includes(queue) && /^(human|manual|person|your_model_id)$/i.test(model)) ||
      (id && !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id))) return null
    return {nonce,port,userId,login,model,queue,type,id}
  } catch { return null }
}
export async function authorizeComputer(config,credential,request) {
  const {ticket} = await post(new URL('/pair',config.exchange),{request},credential)
  if (!/^[\w-]+\.[\w-]+$/.test(ticket || '')) throw Error('Invalid computer approval')
  return 'http://127.0.0.1:'+request.port+'/approve#'+ticket
}
