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

const mapQueues = ['creator','design','mapmaker']
const queues = ['prove','search','calculate','english','checkstatement','checkproof','librarian',...mapQueues]
const pairFields = ['nonce','port','userId','login','queue','model','type','id']
const attestationFields = ['userId','login','model','queue','id','issue','digest','issuedAt']
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const lifetime = 2 * 60 * 60 * 1000
const encoder = new TextEncoder()

const exactFields = (value,fields) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === fields.length && fields.every(key=>Object.hasOwn(value,key))

function validActor({userId,login,queue,model}) {
  return Number.isSafeInteger(userId) && userId > 0 &&
    typeof login === 'string' && /^[a-zA-Z0-9](?:[a-zA-Z0-9]|-(?=[a-zA-Z0-9])){0,38}$/.test(login) &&
    queues.includes(queue) && typeof model === 'string' && /^[a-zA-Z0-9._:/-]{1,100}$/.test(model) &&
    (!mapQueues.includes(queue) || (/[a-z0-9]/i.test(model) && !/^(?:human|manual|person|your_model_id)$/i.test(model)))
}

function validPairRequest(value) {
  if (!exactFields(value,pairFields) || !validActor(value)) return false
  const {nonce,port,queue,type,id} = value
  return typeof nonce === 'string' && /^[a-zA-Z0-9_-]{43}$/.test(nonce) &&
    Number.isInteger(port) && port >= 1024 && port <= 65535 &&
    (type === '' || (['prove','checkstatement','checkproof'].includes(queue) &&
      ['computational','standard','research'].includes(type))) &&
    typeof id === 'string' && (id === '' || uuid.test(id))
}

function validMapTarget({id,issue,digest}) {
  return typeof id === 'string' && uuid.test(id) && Number.isSafeInteger(issue) && issue > 0 &&
    typeof digest === 'string' && /^[a-f0-9]{64}$/.test(digest)
}

function encode(bytes) {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'')
}
function decode(value) {
  const bytes = Uint8Array.from(atob(value.replaceAll('-','+').replaceAll('_','/')),ch=>ch.charCodeAt(0))
  if (encode(bytes) !== value) throw Error('Invalid ticket encoding')
  return bytes
}

// A public map signature must never be accepted as a private pairing ticket.
const pairDomain = 'ProofAtlas:agent-pair:v1\0'
const mapDomain = 'ProofAtlas:map-attestation:v1\0'
const signingKey = secret => crypto.subtle.importKey('raw',encoder.encode(secret),
  {name:'HMAC',hash:'SHA-256'},false,['sign','verify'])

async function sign(secret,domain,value) {
  const payload = encode(encoder.encode(JSON.stringify(value)))
  const signature = await crypto.subtle.sign('HMAC',await signingKey(secret),encoder.encode(domain+payload))
  return payload+'.'+encode(new Uint8Array(signature))
}

async function verifySigned(secret,domain,token) {
  if (typeof token !== 'string' || !/^[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]{43}$/.test(token)) return
  const [payload,signature] = token.split('.')
  if (!await crypto.subtle.verify('HMAC',await signingKey(secret),decode(signature),encoder.encode(domain+payload))) return
  return JSON.parse(new TextDecoder().decode(decode(payload)))
}

async function verifyTicket(secret,ticket) {
  const {request,expiresAt} = await verifySigned(secret,pairDomain,ticket) || {}
  const now = Date.now()
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= now || expiresAt > now+lifetime || !validPairRequest(request)) return
  return {request,expiresAt}
}

async function attestMap(secret,mapKey,body,headers,error) {
  if (!exactFields(body,['ticket','id','issue','digest']) || !validMapTarget(body)) return error(400,'invalid_request')
  const {ticket,id,issue,digest} = body
  const pairing = await verifyTicket(secret,ticket).catch(()=>null)
  if (!pairing) return error(401,'invalid_ticket')
  const {userId,login,model,queue,id:scope} = pairing.request
  if (!mapQueues.includes(queue) || (scope && scope !== id)) return error(403,'scope_denied')
  // GitHub checks the actual PR author, lease and atlas.json digest against this public record.
  const payload = {userId,login,model,queue,id,issue,digest,issuedAt:Date.now()}
  const attestation = await sign(mapKey,mapDomain,payload).catch(()=>null)
  if (!attestation) return error(503,'signing_failed')
  return Response.json({attestation},{headers})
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
    if (!['/exchange','/pair','/verify-pair','/attest-map','/verify-map'].includes(path) || url.search) return error(404,'not_found')
    const from = request.headers.get('Origin')
    // The local agent and GitHub workflow send signed data without a browser Origin.
    const signedRequest = ['/verify-pair','/attest-map','/verify-map'].includes(path)
    if (from !== origin && !(signedRequest && from === null)) return error(403,'origin_denied')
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
    if ((path === '/attest-map' || path === '/verify-map') && !env.MAP_SIGNING_SECRET) return error(503,'map_not_configured')
    if (path === '/attest-map') return attestMap(env.GITHUB_CLIENT_SECRET,env.MAP_SIGNING_SECRET,body,headers,error)
    if (Object.keys(body).length !== 1) return error(400,'invalid_request')
    if (path === '/verify-map') {
      const payload = await verifySigned(env.MAP_SIGNING_SECRET,mapDomain,body.attestation).catch(()=>null)
      if (!exactFields(payload,attestationFields) || !validActor(payload) || !mapQueues.includes(payload.queue) ||
          !validMapTarget(payload) || !Number.isSafeInteger(payload.issuedAt) || payload.issuedAt <= 0) {
        return error(401,'invalid_attestation')
      }
      return Response.json(payload,{headers})
    }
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
      const ticket = await sign(env.GITHUB_CLIENT_SECRET,pairDomain,{request:body.request,expiresAt:Date.now()+lifetime})
      return Response.json({ticket},{headers})
    } catch {
      return error(502,'github_error')
    }
  }
}
