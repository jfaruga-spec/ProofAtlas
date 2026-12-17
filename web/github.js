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

export async function publish(previous, tree, token) {
  const api = async (path, method = 'GET', body) => {
    const response = await fetch(endpoint(previous.repo) + '/git/' + path, {
      method,
      headers: {Accept:'application/vnd.github+json', Authorization:'Bearer ' + token, 'Content-Type':'application/json'},
      body: body && JSON.stringify(body),
      redirect:'error',cache:'no-store'
    })
    const json = await response.json()
    if (!response.ok) throw Error(json.message || 'GitHub could not publish this change.')
    return json
  }
  const head = await api('ref/heads/main')
  if (head.object.sha !== previous.commit) throw Error('The main branch has changed. Download your draft, then reload the latest map before publishing.')
  const base = await api('commits/'+previous.commit)
  const created = await api('trees','POST',{base_tree:base.tree.sha, tree})
  const commit = await api('commits','POST',{message:'Update the ProofAtlas map and contributions',parents:[previous.commit],tree:created.sha})
  await api('refs/heads/main','PATCH',{sha:commit.sha,force:false})
  return commit.sha
}

export async function reservations(repo) {
  const active = new Map()
  for (const kind of ['issues','pulls']) {
    let page = 1
    while (true) {
      const response = await fetch(endpoint(repo) + '/' + kind + '?state=open&per_page=100&page=' + page++)
      if (!response.ok) throw Error('Unable to load current reservations.')
      const rows = await response.json()
      for (const row of rows) {
        if (kind === 'issues') {
          if (row.pull_request || !/^ProofAtlas reservation\r?\n/.test(row.body)) continue
          const match = row.title.match(/^ProofAtlas lease (prove|english|librarian|creator|mapmaker) ([\da-f-]+)$/i)
          if (match && Date.parse(row.created_at)+7200000 > Date.now()) active.set(match[1]+'/'+match[2],'Reserved')
        } else {
          const key = row.head.ref.match(/^proofatlas\/((prove|english|librarian|creator|mapmaker)\/[\da-f-]+)-\d+$/i)?.[1]
          if (key) active.set(key,'In review')
        }
      }
      if (rows.length < 100) break
    }
  }
  return active
}
