import { createHash } from 'node:crypto'

// The public verifier is fixed here, never read from a PR, task or submitted file.
const service = 'https://proofatlas-login-341563910.cloud-oauth.workers.dev'
const digest = content => createHash('sha256').update(content).digest('hex')
const mapQueues = ['creator','design','mapmaker']
const token = /^[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+$/
const label = 'ProofAtlas map signature: '

async function post(path,data) {
  const response = await fetch(service+path,{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify(data),redirect:'error',cache:'no-store',signal:AbortSignal.timeout(20000)
  })
  if (!response.ok) throw Error('Map authorization failed. Use an active paired agent for the assigned task.')
  return response.json()
}

export async function verifyMapSession(ticket,user,queue,id,model) {
  if (!mapQueues.includes(queue)) return
  const {request,expiresAt} = await post('/verify-pair',{ticket})
  if (!request || !(expiresAt>Date.now()) || request.queue!==queue || request.model!==model ||
      request.userId!==user.id || request.login!==user.login || (request.id && request.id!==id)) {
    throw Error('This AI session does not match the GitHub account or assigned map task.')
  }
}

export async function mapAttestation({ticket,userId,login,queue,id,issue,content}) {
  if (!ticket || !token.test(ticket) || !mapQueues.includes(queue)) throw Error('A paired agent is required to change the map.')
  const sha = digest(content)
  const {attestation} = await post('/attest-map',{ticket,id,issue,digest:sha})
  if (!token.test(attestation)) throw Error('Invalid map signature.')
  const verified = await post('/verify-map',{attestation})
  if (verified.userId!==userId || verified.login!==login || verified.queue!==queue ||
      verified.id!==id || verified.issue!==issue || verified.digest!==sha) throw Error('Wrong map authorization scope.')
  return label+attestation
}

export async function verifyMapChange({pr,issues,content,fileCount}) {
  if (!pr || fileCount!==1 || pr.base?.ref!=='main' || pr.user?.type!=='User') throw Error('Only a paired agent can submit atlas.json in its own pull request.')
  const lines = (pr.body || '').split(/\r?\n/).filter(line=>line.startsWith(label))
  const attestation = lines[0]?.slice(label.length)
  if (lines.length!==1 || !token.test(attestation)) throw Error('Missing or ambiguous paired agent signature.')
  const signed = await post('/verify-map',{attestation})
  const {issue,queue,id,model,userId,issuedAt} = signed
  const reservation = issues.find(item=>!item.pull_request && item.number===issue)
  const since = Date.parse(reservation?.created_at)
  const linesOfLease = reservation?.body?.split(/\r?\n/) || []
  if (digest(content)!==signed.digest || !mapQueues.includes(queue) || pr.user.id!==userId ||
      pr.head?.ref!=='proofatlas/'+queue+'/'+id+'-'+issue ||
      reservation?.user?.id!==userId || reservation.title!=='ProofAtlas lease '+queue+' '+id ||
      linesOfLease[0]!=='ProofAtlas reservation' || linesOfLease[1]!=='Model: '+model ||
      !Number.isFinite(since) || !Number.isSafeInteger(issuedAt) || issuedAt<since-5000 ||
      issuedAt>=since+7200000 || (reservation.closed_at && Date.parse(reservation.closed_at)+5000<issuedAt)) {
    throw Error('Map signature does not match the file, contributor, reservation or task.')
  }
  return signed
}
