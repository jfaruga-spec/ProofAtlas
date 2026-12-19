// Published reports belong to their scope, independently of formal proof nodes.
export function publishedReports(atlas, assignments) {
  const groups = new Map([...atlas.problems,...(atlas.subproblems || [])].map(p=>[p.id,p]))
  const reports = []
  for (const task of assignments) {
    if (!task.answer || !['search','calculate'].includes(task.queue)) continue
    const group = groups.get(task.scopeId)
    if (!group || group.type==='information') continue
    const parent = group.problemId ? groups.get(group.problemId) : group
    if (!parent || parent.type==='information') continue
    const scope = group===parent ? parent.name : parent.name+' / '+group.name
    reports.push({...task, parentId:parent.id, scope})
  }
  return reports
}

export function filterReports(reports, {problemId, lane, search=''}) {
  const query = search.trim().toLowerCase()
  return reports.filter(r=>(!lane || r.queue===lane) &&
    (!problemId || r.parentId===problemId || r.scopeId===problemId) &&
    (!query || [r.title,r.scope,r.statement,r.answer,r.queue].some(value=>value.toLowerCase().includes(query))))
}

export function taskQueues(atlas, statusOf, ready, needsEnglish, drafts, assignments=[]) {
  const {problems,subproblems,nodes} = atlas
  const scopes = [...problems,...subproblems]
  const scopeById = new Map(scopes.map(p=>[p.id,p]))
  const ids = p => ({problemIds:[p.problemId || p.id],subproblemIds:p.problemId?[p.id]:[]})
  const scoped = (p,statement) => ({...ids(p),id:p.id,title:p.name,
    kind:p.problemId?'subproblem':'problem',dependencies:[],statement})
  const proofs = scopes.filter(p=>p.type!=='information')
  const creator = proofs.map(p=>scoped(p,'Propose a new path and supporting lemmas.'))
  const design = proofs.map(p=>scoped(p,'Create a Prove, Search or Calculate task for a Contributor.'))
  const mapmaker = scopes.map(p=>scoped(p,'Organize circles, information and accepted proof connections.'))
  const tasks = {prove:nodes.filter(ready),search:[],calculate:[],english:nodes.filter(needsEnglish),
    librarian:drafts,creator,design,mapmaker}
  for (const assignment of assignments) {
    const group = scopeById.get(assignment.scopeId)
    if (!group || group.type==='information' || assignment.answer || !['search','calculate'].includes(assignment.queue)) continue
    tasks[assignment.queue].push({...assignment,...ids(group),kind:assignment.queue,dependencies:[]})
  }
  return tasks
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
