export function taskQueues(atlas, statusOf, ready, needsEnglish, drafts, reviews) {
  const {problems,subproblems,nodes} = atlas
  const organized = new Set()
  for (const n of nodes) {
    if (statusOf(n.id) !== 'verified') continue
    for (const id of [...n.problemIds,...n.subproblemIds]) organized.add(id)
    if (!n.problemIds.length && problems.length) organized.add(problems.find(p=>p.type!=='information')?.id)
  }
  const creator = [...problems,...subproblems].filter(p=>p.type!=='information').map(p => ({
    id:p.id,title:p.name,kind:p.problemId?'subproblem':'problem',dependencies:[],
    problemIds:[p.problemId || p.id],subproblemIds:p.problemId?[p.id]:[],
    statement:'Propose a new path and supporting lemmas.'
  }))
  const mapmaker = creator.filter(p=>organized.has(p.id)).map(p=>({...p,statement:'Organize verified nodes and connections.'}))
  return {prove:nodes.filter(ready),english:nodes.filter(needsEnglish),librarian:drafts,mapreview:reviews,creator,mapmaker}
}

export function mapEdits(before,after) {
  const edits = []
  for (const collection of ['problems','subproblems','nodes','categories']) {
    const initial = new Map(before[collection].map(item=>[item.id,item]))
    for (const item of after[collection]) {
      const was = initial.get(item.id)
      initial.delete(item.id)
      const name = item.title || item.name
      if (!was) edits.push('Added · '+name)
      else {
        const keys = new Set([...Object.keys(item),...Object.keys(was)])
        const diff = [...keys].filter(k=>JSON.stringify(was[k])!==JSON.stringify(item[k]))
        if (diff.length) edits.push('Edited · '+name+' ('+diff.join(', ')+')')
      }
    }
    for (const item of initial.values()) edits.push('Removed · '+(item.title || item.name))
  }
  return edits
}
