import { createHash } from 'node:crypto'

const hash = data => createHash('sha256').update(JSON.stringify(data)).digest('hex')
const accepted = review => review?.decision === 'approve'
const person = user => user?.type === 'User' && Number.isSafeInteger(user.id) && user.id > 0
const override = user => ({decision:'approve',login:user.login,id:user.id,admin:true,note:'Admin submission'})
export const decisionPath = /^checks\/([0-9a-f-]{36})\.(statement|proof)\.json$/i
export const sourceFile = /^proofs\/([0-9a-f-]{36})\.(lean|en)$/i

// Locations and grouping are editorial. Mathematical changes start a new review.
export function claimKey(node) {
  return hash([node.id,node.kind,node.engine,node.taskType ?? 'standard',node.title,node.statement,node.dependencies])
}

function review(record,part,submission,data) {
  const {author,lease,branch} = submission
  if (!person(author) || record.blocked.includes(author.id)) throw Error('A different GitHub account must review this contribution.')
  if (!lease || lease.user?.id !== author.id || lease.pull_request ||
      lease.title !== 'ProofAtlas lease check'+part+' '+record.id ||
      !/^ProofAtlas reservation\r?\n/.test(lease.body) ||
      branch !== 'proofatlas/check'+part+'/'+record.id+'-'+lease.number) {
    throw Error('The Checker PR must match the independently reserved task.')
  }
  if (record[part] || !record[part+'Target'] || data?.target !== record[part+'Target']) throw Error('This review is stale or already decided.')
  if (part==='proof' && !accepted(record.statement)) throw Error('Check the statement first.')
  if (!['approve','revise'].includes(data.decision) || typeof data.note!=='string' || !data.note.trim() ||
      Object.keys(data).length !== 3) throw Error('A Checker decision needs a target, approve or revise, and a reason.')
  record[part] = {...data,id:author.id,login:author.login}
}

export function records(ownerId) {
  const checks = new Map()
  const authors = new Map()
  function track(id,submission) {
    if (!authors.has(id)) authors.set(id,new Set())
    const blocked = authors.get(id)
    if (person(submission.author)) blocked.add(submission.author.id)
    if (person(submission.lease?.user)) blocked.add(submission.lease.user.id)
    for (const id of submission.assignees || []) blocked.add(id)
    return [...blocked]
  }
  function updateProof(record) {
    record.proofTarget = record.source && accepted(record.statement)
      ? hash([record.statementTarget,record.source,record.sourceCommit]) : null
    if (record.proofTarget && record.solver?.id===ownerId && record.ownerSource) {
      record.proof = override(record.solver)
    }
  }
  function apply(submission) {
    const {sha,author,nodes,sources=[],decision} = submission
    if (decision) {
      const current = checks.get(decision.id)
      if (!current) throw Error('Unknown review target.')
      review(current,decision.part,submission,decision.data)
      updateProof(current)
      return
    }
    if (nodes) {
      const seen = new Set()
      for (const node of nodes) {
        if (node.kind==='definition') continue
        const {id} = node
        seen.add(id)
        const key = claimKey(node)
        const old = checks.get(id)
        if (key===old?.key) continue
        if (!person(author)) throw Error('Submit mathematical changes through an authenticated pull request.')
        const record = {
          id, key, engine:node.engine, statementTarget:hash([key,sha]), proofTarget:null,
          blocked:track(id,submission), proposerId:author.id, proposer:author.login,
          source:old?.engine===node.engine ? old?.source : null,
          sourceCommit:old?.sourceCommit, solver:old?.solver, ownerSource:false
        }
        checks.set(id,record)
      }
      for (const id of checks.keys()) if (!seen.has(id)) checks.delete(id)
    }
    for (const {id,digest,engine} of sources) {
      const record = checks.get(id)
      if (!record || record.engine!==engine || record.source===digest) continue
      if (!person(author)) throw Error('Submit proof changes through an authenticated pull request.')
      record.source = digest
      record.sourceCommit = sha
      record.blocked = track(id,submission)
      record.solver = digest ? {id:author.id,login:author.login} : null
      record.ownerSource = Boolean(digest && author.id===ownerId &&
        (!submission.lease || submission.lease.user?.id===ownerId))
      delete record.proof
      if (record.statement?.admin) delete record.statement
      if (record.ownerSource && record.proposerId===ownerId && !record.statement) record.statement = override(author)
      updateProof(record)
    }
  }
  function snapshot(atlas,sourceHashes,results) {
    const published = {}
    for (const node of atlas.nodes) {
      const id = node.id
      if (node.kind==='definition') continue
      const record = checks.get(id)
      if (!record || record.key!==claimKey(node) || (record.source || null)!==(sourceHashes[id] || null)) {
        throw Error('Review history does not match the published files for '+id)
      }
      const copy = {...record}
      if (results[id]?.status!=='verified' || results[id]?.engine!==record.engine || results[id]?.sha256!==record.source) {
        delete copy.proof
        copy.proofTarget = null
      }
      published[id] = copy
    }
    return published
  }
  return {apply,snapshot}
}
