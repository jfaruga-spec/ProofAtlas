// Deploy separately from Pages. Only this worker receives the GitHub client secret.
const origin = 'https://jfaruga-spec.github.io'
const callback = origin + '/ProofAtlas/'
const endpoint = 'https://github.com/login/oauth/access_token'
const maxBytes = 2048

// Check the actual size even if the request has no Content-Length.
async function readJSON(request) {
  const reader = request.body?.getReader()
  if (!reader) return
  const buffer = new Uint8Array(maxBytes)
  let length = 0
  for (;;) {
    const {value,done} = await reader.read()
    if (done) break
    if (value.byteLength > maxBytes - length) {
      await reader.cancel()
      return
    }
    buffer.set(value,length)
    length += value.byteLength
  }
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,length)))
}

function validGrant(grant) {
  if (Object.keys(grant).length !== 2) return
  const {code,verifier} = grant
  if (typeof code !== 'string' || !/^[a-zA-Z0-9._~-]{1,512}$/.test(code)) return
  if (typeof verifier !== 'string' || !/^[a-zA-Z0-9._~-]{43,128}$/.test(verifier)) return
  return true
}

// Workers accepts manual redirects. Both calls below reject all non-2xx responses.
async function exchange(grant,env,headers,error) {
  if (!env?.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET) return error(503,'not_configured')
  try {
    const response = await fetch(endpoint,{
      method:'POST',
      redirect:'manual',
      signal:AbortSignal.timeout(10000),
      headers:{Accept:'application/json','Content-Type':'application/x-www-form-urlencoded','User-Agent':'ProofAtlas'},
      body:new URLSearchParams({
        client_id:env.GITHUB_CLIENT_ID,
        client_secret:env.GITHUB_CLIENT_SECRET,
        redirect_uri:callback,
        code:grant.code,
        code_verifier:grant.verifier
      })
    })
    // Never forward GitHub diagnostics, refresh tokens or other upstream metadata.
    if (!response.ok) return error(502,'github_error')
    const data = await response.json()
    if (data?.error) return error(400,'authorization_failed')
    const {access_token,expires_in} = data
    if (typeof access_token !== 'string' || !access_token || /\s/.test(access_token) ||
        (expires_in !== undefined && (!Number.isSafeInteger(expires_in) || expires_in <= 0))) {
      return error(502,'github_error')
    }
    return Response.json({access_token,expires_in},{headers})
  } catch {
    return error(502,'github_error')
  }
}

const queues = ['prove','english','creator','mapmaker','checkstatement','checkproof','librarian','mapreview']
const pairFields = ['nonce','port','userId','login','queue','model','type','id']
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const lifetime = 2 * 60 * 60 * 1000
const encoder = new TextEncoder()

function validPairRequest(value) {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== pairFields.length ||
      !pairFields.every(key=>Object.hasOwn(value,key))) return false
  const {nonce,port,userId,login,queue,model,type,id} = value
  return typeof nonce === 'string' && /^[a-zA-Z0-9_-]{43}$/.test(nonce) &&
    Number.isInteger(port) && port >= 1024 && port <= 65535 &&
    Number.isSafeInteger(userId) && userId > 0 &&
    typeof login === 'string' && /^[a-zA-Z0-9](?:[a-zA-Z0-9]|-(?=[a-zA-Z0-9])){0,38}$/.test(login) &&
    queues.includes(queue) && typeof model === 'string' && /^[a-zA-Z0-9._:/-]{1,100}$/.test(model) &&
    (type === '' || (['prove','checkstatement','checkproof'].includes(queue) &&
      ['computational','standard','research'].includes(type))) &&
    typeof id === 'string' && (id === '' || (queue === 'mapreview'
      ? /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id)) : uuid.test(id)))
}

function encode(bytes) {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'')
}
function decode(value) {
  const bytes = Uint8Array.from(atob(value.replaceAll('-','+').replaceAll('_','/')),ch=>ch.charCodeAt(0))
  if (encode(bytes) !== value) throw Error('Invalid ticket encoding')
  return bytes
}

// The signed input is domain-separated and binds the CLI nonce and every task parameter.
// The CLI must also compare that nonce and the complete request against its pending pairing.
const ticketMessage = value => encoder.encode('ProofAtlas:agent-pair:v1\0'+value)
const signingKey = secret => crypto.subtle.importKey('raw',encoder.encode(secret),
  {name:'HMAC',hash:'SHA-256'},false,['sign','verify'])

async function signTicket(secret,request) {
  const payload = encode(encoder.encode(JSON.stringify({request,expiresAt:Date.now()+lifetime})))
  const signature = await crypto.subtle.sign('HMAC',await signingKey(secret),ticketMessage(payload))
  return payload+'.'+encode(new Uint8Array(signature))
}

async function verifyTicket(secret,ticket) {
  if (typeof ticket !== 'string' || !/^[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]{43}$/.test(ticket)) return
  const [payload,signature] = ticket.split('.')
  if (!await crypto.subtle.verify('HMAC',await signingKey(secret),decode(signature),ticketMessage(payload))) return
  const {request,expiresAt} = JSON.parse(new TextDecoder().decode(decode(payload)))
  const now = Date.now()
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= now || expiresAt > now+lifetime || !validPairRequest(request)) return
  return {request,expiresAt}
}

export default {
  async fetch(request,env) {
    const headers = new Headers({
      'Cache-Control':'no-store',
      'Vary':'Origin',
      'X-Content-Type-Options':'nosniff'
    })
    const error = (status,message) => Response.json({error:message},{status,headers})
    const url = new URL(request.url)
    const path = url.pathname
    if (!['/exchange','/pair','/verify-pair'].includes(path) || url.search) return error(404,'not_found')
    const from = request.headers.get('Origin')
    // Only the CLI can omit Origin when validating an already signed ticket.
    if (from !== origin && !(path === '/verify-pair' && from === null)) return error(403,'origin_denied')
    if (from === origin) headers.set('Access-Control-Allow-Origin',origin)
    if (request.method === 'OPTIONS') {
      if (request.headers.get('Access-Control-Request-Method') !== 'POST') return error(403,'method_denied')
      headers.set('Access-Control-Allow-Methods','POST')
      headers.set('Access-Control-Allow-Headers',path === '/pair'?'Content-Type, Authorization':'Content-Type')
      return new Response(null,{status:204,headers})
    }
    if (request.method !== 'POST') {
      headers.set('Allow','POST, OPTIONS')
      return error(405,'method_not_allowed')
    }
    if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get('Content-Type') || '')) {
      return error(415,'json_required')
    }
    const body = await readJSON(request).catch(()=>null)
    if (!body || typeof body !== 'object' || Array.isArray(body)) return error(400,'invalid_request')
    if (path === '/exchange') {
      if (!validGrant(body)) return error(400,'invalid_request')
      return exchange(body,env,headers,error)
    }
    if (!env?.GITHUB_CLIENT_SECRET) return error(503,'not_configured')
    if (Object.keys(body).length !== 1) return error(400,'invalid_request')
    if (path === '/verify-pair') {
      const payload = await verifyTicket(env.GITHUB_CLIENT_SECRET,body.ticket).catch(()=>null)
      if (!payload) return error(401,'invalid_ticket')
      return Response.json(payload,{headers})
    }
    if (!validPairRequest(body.request)) return error(400,'invalid_request')
    const auth = request.headers.get('Authorization')
    if (!auth || !/^Bearer ghu_[a-zA-Z0-9._~-]+$/.test(auth)) return error(401,'signin_required')
    try {
      const profile = await fetch('https://api.github.com/user',{
        redirect:'manual',
        signal:AbortSignal.timeout(10000),
        headers:{Authorization:auth,Accept:'application/vnd.github+json','User-Agent':'ProofAtlas'}
      })
      if (profile.status === 401) return error(401,'signin_required')
      if (!profile.ok) return error(502,'github_error')
      const user = await profile.json()
      if (user.type !== 'User' || user.id !== body.request.userId || user.login !== body.request.login) {
        return error(403,'account_mismatch')
      }
      const ticket = await signTicket(env.GITHUB_CLIENT_SECRET,body.request)
      return Response.json({ticket},{headers})
    } catch {
      return error(502,'github_error')
    }
  }
}
