export const sourcePath = node => 'proofs/' + node.id + (node.engine === 'endash' ? '.en' : '.lean')
const endpoint = repo => 'https://api.github.com/repos/' + repo

export async function snapshots() {
  const response = await fetch('./data.json', {cache:'no-store'})
  if (!response.ok) throw Error('Could not load the proof map.')
  return response.json()
}

function files(data) {
  const entries = new Map()
  entries.set('atlas.json',JSON.stringify(data.atlas,null,2)+'\n')
  for (const n of data.atlas.nodes) {
    if (data.sources[n.id]) entries.set(sourcePath(n),data.sources[n.id])
    if (data.english[n.id] && data.results[n.id]?.status === 'verified') {
      entries.set('proofs/'+n.id+'.md','<!-- source-sha256: '+data.results[n.id].sha256+' -->\n'+data.english[n.id].trim()+'\n')
    }
  }
  return entries
}

export function changes(previous, draft) {
  const before = files(previous)
  const after = files(draft)
  const tree = []
  for (const [path,content] of after) {
    if (before.get(path) !== content) tree.push({path, mode:'100644', type:'blob',content})
  }
  for (const path of before.keys()) {
    if (!after.has(path)) tree.push({path, mode:'100644',type:'blob',sha:null})
  }
  const stillPresent = new Set(draft.atlas.nodes.filter(n => n.kind !== 'definition' && draft.sources[n.id]).map(n => n.id))
  for (const path of previous.trackedTexts || []) {
    const id = path.match(/^(?:proofs|reviews)\/([a-f0-9-]+)\.(?:md|json)$/i)?.[1]
    if (!id || tree.some(change => change.path === path)) continue
    const replaced = previous.sources[id] !== draft.sources[id] || previous.english[id] !== draft.english[id]
    if (!stillPresent.has(id) || replaced) tree.push({path, mode:'100644', type:'blob', sha:null})
  }
  return tree
}

export async function connectAccount(repo, token) {
  if (!token || /\s/.test(token)) throw Error('Enter a GitHub access token.')
  const read = async url => {
    const response = await fetch(url,{headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json'},redirect:'error',cache:'no-store'})
    if (!response.ok) throw Error('GitHub could not verify this account. Check the token and its repository access.')
    return response.json()
  }
  const [user,repository] = await Promise.all([read('https://api.github.com/user'),read(endpoint(repo))])
  if (user.type!=='User' || !Number.isSafeInteger(user.id) || !user.login) throw Error('A personal GitHub account is required.')
  const admin = user.id===repository.owner?.id
  return {id:user.id,login:user.login,admin,write:admin || repository.permissions?.push===true}
}

const proofFile = /^proofs\/([a-f0-9-]{36})\.(?:lean|en)$/i
export function needsProposal(tree) {
  return tree.some(entry=>entry.path==='atlas.json' || proofFile.test(entry.path))
}

// Only an owner's own proof additions can use the immediate path. Existing
// map placements, statements, memberships and other files stay under review.
export function immediateProof(previous,draft,tree,account) {
  if (!account?.admin) return false
  const files = tree.filter(entry=>proofFile.test(entry.path))
  if (!files.length || files.some(entry=>!entry.content?.trim()) ||
      tree.some(entry=>entry.path!=='atlas.json' && !proofFile.test(entry.path))) return false
  const {nodes,categories,...rest} = draft.atlas
  const {nodes:old,categories:prior,...before} = previous.atlas
  const same = (a,b)=>JSON.stringify(a)===JSON.stringify(b)
  if (!same(rest,before) || !same(nodes.slice(0,old.length),old) || !same(categories.slice(0,prior.length),prior)) return false
  const additions = nodes.slice(old.length)
  return additions.every(n=>files.some(f=>f.path===sourcePath(n))) &&
    categories.slice(prior.length).every(c=>additions.some(n=>n.categoryId===c.id))
}

// Retain the branch if creating the PR fails and the user retries in the same tab.
const submittedBranches = new Map()

export async function publish(previous, tree, token, immediate = false, account) {
  if (immediate) {
    const current = await connectAccount(previous.repo,token)
    if (!current.admin || current.id!==account?.id) throw Error('Only the repository owner can publish an admin proof.')
  }
  const api = async (path, method = 'GET', body) => {
    const response = await fetch(endpoint(previous.repo) + '/' + path, {
      method,
      headers: {Accept:'application/vnd.github+json', Authorization:'Bearer ' + token, 'Content-Type':'application/json'},
      body: body && JSON.stringify(body),
      redirect:'error',cache:'no-store'
    })
    const json = await response.json()
    if (!response.ok) throw Error(json.message || 'GitHub could not publish this change.')
    return json
  }
  const head = await api('git/ref/heads/main')
  if (head.object.sha !== previous.commit) throw Error('The main branch has changed. Download your draft, then reload the latest map before publishing.')
  const base = await api('git/commits/'+previous.commit)
  const created = await api('git/trees','POST',{base_tree:base.tree.sha, tree})
  const commit = await api('git/commits','POST',{message:'Update the ProofAtlas map and contributions',parents:[previous.commit],tree:created.sha})
  if (needsProposal(tree)) {
    const proofs = tree.filter(entry=>proofFile.test(entry.path))
    const map = tree.some(entry=>entry.path==='atlas.json')
    const one = proofs.length===1 && !map ? proofs[0].path.match(proofFile)[1] : null
    const key = (account?.id || '') + '/' + previous.repo + '/' + previous.commit + '/' + created.sha
    let pending = submittedBranches.get(key)
    let review
    if (!pending) {
      const branch = (one ? 'proofatlas/prove/'+one+'-' : 'proofatlas/map-edit/') + crypto.randomUUID()
      await api('git/refs','POST',{ref:'refs/heads/' + branch,sha:commit.sha})
      pending = {branch,sha:commit.sha}
      submittedBranches.set(key,pending)
    } else {
      const pulls = await api('pulls?state=open&base=main&head=' + encodeURIComponent(previous.repo.split('/')[0] + ':' + pending.branch))
      review = pulls[0]
    }
    review ??= await api('pulls','POST',{
      title:immediate?'Publish an admin proof':map?'Review ProofAtlas map edits':'Review formal proof',
      base:'main',head:pending.branch,
      body:immediate?'Admin proof submitted by the repository owner. Formal verification still applies.':
        !map?'Formal source for independent verification in ProofAtlas.':'Map changes submitted from ProofAtlas. A Librarian should inspect the complete diff, including any associated proof files, before approving this revision. Close without merging to reject.'
    })
    if (immediate) {
      if (review.user?.id!==account.id || review.head?.sha!==pending.sha) throw Error('The proof author or revision changed. Review the pull request on GitHub.')
      const result = await api('pulls/'+review.number+'/merge','PUT',{sha:pending.sha,merge_method:'merge'})
      if (!result.merged) throw Error('Proof submitted. Open pull request #'+review.number+' to finish publication.')
      submittedBranches.delete(key)
      return result.sha
    }
    submittedBranches.delete(key)
    return review
  }
  await api('git/refs/heads/main','PATCH',{sha:commit.sha,force:false})
  return commit.sha
}

async function* pages(repo,path) {
  for (let page=1;;page++) {
    const url = endpoint(repo) + '/' + path + (path.includes('?') ? '&' : '?') + 'per_page=100&page=' + page
    const response = await fetch(url,{cache:'no-store'})
    if (!response.ok) throw Error('Unable to load current tasks.')
    const rows = await response.json()
    yield* rows
    if (rows.length < 100) return
  }
}

export function reviewTask(pr) {
  return {id:String(pr.number),kind:'revision',title:'#'+pr.number+' · '+pr.title,
    statement:'Review map edits by @'+pr.user.login,dependencies:[],problemIds:[]}
}

export async function reservations(repo) {
  const active = new Map()
  const reviews = []
  for await (const row of pages(repo,'issues?state=open')) {
    if (row.pull_request || !/^ProofAtlas reservation\r?\n/.test(row.body)) continue
    const match = row.title.match(/^ProofAtlas lease (prove|checkstatement|checkproof|english|librarian|creator|mapmaker|mapreview) ([\da-f-]+)$/i)
    if (match && Date.parse(row.created_at)+7200000 > Date.now()) active.set(match[1]+'/'+match[2],'Reserved')
  }
  for await (const row of pages(repo,'pulls?state=open')) {
    if (row.base.ref !== 'main') continue
    const key = row.head.ref.match(/^proofatlas\/((prove|checkstatement|checkproof|english|librarian|creator|mapmaker)\/[\da-f-]{36})-[\w.-]+$/i)?.[1]
    if (key) active.set(key,'In review')
    for await (const file of pages(repo,'pulls/'+row.number+'/files')) {
      if (file.filename !== 'atlas.json' && file.previous_filename !== 'atlas.json') continue
      reviews.push(reviewTask(row))
      break
    }
  }
  return {active,reviews}
}
