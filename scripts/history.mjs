import { verifyMapChange } from './agent-map.mjs'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { records, decisionPath, sourceFile } from './checks.mjs'

const git = (...args) => execFileSync('git',args,{maxBuffer:128*1024*1024})
const lines = (...args) => git(...args).toString().trim().split('\n').filter(Boolean)
const digest = value => createHash('sha256').update(value).digest('hex')

async function pages(repo,path,token) {
  const values = []
  for (let page=1;;page++) {
    const response = await fetch('https://api.github.com/repos/'+repo+'/'+path+'&per_page=100&page='+page,{
      headers:{Accept:'application/vnd.github+json',Authorization:'Bearer '+token},
      redirect:'error',signal:AbortSignal.timeout(30000)
    })
    if (!response.ok) throw Error('Cannot verify GitHub authorship ('+response.status+').')
    const batch = await response.json()
    values.push(...batch)
    if (batch.length<100) return values
  }
}

// Only an authenticated PR has an author. Git metadata, JSON login fields
// and the person who clicked Merge are never identity evidence.
export function replay(ownerId,events,pulls,issues) {
  const ledger = records(ownerId)
  const byMerge = new Map(pulls.filter(p=>p.merged_at && p.base.ref==='main').map(p=>[p.merge_commit_sha,p]))
  const byNumber = new Map(issues.filter(i=>!i.pull_request).map(i=>[i.number,i]))
  const provers = new Map()
  for (const issue of byNumber.values()) {
    const id = issue.title.match(/^ProofAtlas lease prove ([0-9a-f-]{36})$/i)?.[1]
    if (!id || !/^ProofAtlas reservation\r?\n/.test(issue.body) || !Number.isSafeInteger(issue.user?.id)) continue
    if (!provers.has(id)) provers.set(id,[])
    provers.get(id).push(issue)
  }
  for (const event of events) {
    const pr = event.pr || byMerge.get(event.sha)
    const branch = pr?.head.ref || ''
    const ticket = branch.match(/^proofatlas\/[a-z]+\/[a-f0-9-]{36}-(\d+)$/i)?.[1]
    const lease = byNumber.get(Number(ticket))
    const assignees = []
    for (const source of event.sources) {
      for (const issue of provers.get(source.id) || []) {
        if (issue.created_at <= (pr?.merged_at || pr?.created_at)) assignees.push(issue.user.id)
      }
    }
    const submission = {...event,author:pr?.user,branch,lease,assignees}
    if (event.decision) {
      if (event.fileCount!==1) throw Error('Checker submissions must contain exactly one decision file.')
      const {id} = event.decision
      if ((provers.get(id)||[]).some(i=>i.user.id===pr?.user.id && i.created_at <= (pr?.merged_at || pr?.created_at))) {
        throw Error('The proof assignee cannot check this task.')
      }
    }
    ledger.apply(submission)
  }
  return ledger
}

function eventAt(sha,pr) {
  const parents = lines('rev-list','--parents','-1',sha)[0].split(' ')
  const files = parents.length===1 ? lines('ls-tree','-r','--name-only',sha)
    : lines('diff','--name-only','--no-renames',parents[1],sha)
  const event = {sha,pr,fileCount:files.length,sources:[]}
  const tree = new Set(lines('ls-tree','-r','--name-only',sha,'--','atlas.json','proofs','checks'))
  for (const file of files) {
    const read = () => git('show',sha+':'+file)
    if (file==='atlas.json') event.nodes = tree.has(file)?JSON.parse(read()).nodes:[]
    const source = file.match(sourceFile)
    if (source) event.sources.push({id:source[1],engine:source[2]==='en'?'endash':'lean',digest:tree.has(file)?digest(read()):null})
    if (file.startsWith('checks/')) {
      const match = file.match(decisionPath)
      if (!match || !tree.has(file)) throw Error('Invalid decision file '+file)
      event.decision = {id:match[1],part:match[2],data:JSON.parse(read())}
    }
  }
  return event
}

export async function publishedChecks(repo,commit,atlas,hashes,results) {
  const {GITHUB_EVENT_PATH,GITHUB_EVENT_NAME,GITHUB_TOKEN,GITHUB_REPOSITORY_OWNER_ID} = process.env
  if (!GITHUB_TOKEN || !GITHUB_EVENT_PATH || !process.env.GITHUB_ACTIONS) return {}
  const ownerId = Number(GITHUB_REPOSITORY_OWNER_ID)
  if (!Number.isSafeInteger(ownerId) || ownerId<1) throw Error('Missing GitHub repository owner ID.')
  const pr = GITHUB_EVENT_NAME==='pull_request' ? JSON.parse(readFileSync(GITHUB_EVENT_PATH)).pull_request : null
  const head = pr?.base.sha || commit
  const history = lines('rev-list','--first-parent','--reverse',head,'--','atlas.json','proofs','checks')
  const events = history.map(sha=>eventAt(sha))
  if (pr) events.push(eventAt(commit,pr))
  // The initial seven problems predate paired agents. Every subsequent live
  // version must be tied to the exact bytes signed for its GitHub reservation.
  const baseline = 'feef73f2b0712aa9caaeaa1b3260b661c5e19bf9'
  const latestMap = events.findLast(event=>event.nodes)
  const verifyMap = latestMap && latestMap.sha!==baseline
  if (!verifyMap && !events.some(event=>event.decision || event.sources.length || event.nodes?.length)) return {}
  const [pulls,issues] = await Promise.all([
    pages(repo,'pulls?state=closed&base=main',GITHUB_TOKEN),
    pages(repo,'issues?state=all',GITHUB_TOKEN)
  ])
  if (verifyMap) {
    const proposal = latestMap.pr || pulls.find(p=>p.merged_at && p.merge_commit_sha===latestMap.sha)
    await verifyMapChange({pr:proposal,issues,content:git('show',latestMap.sha+':atlas.json'),fileCount:latestMap.fileCount})
  }
  const ledger = replay(ownerId,events,pulls,issues)
  return ledger.snapshot(atlas,hashes,results)
}
