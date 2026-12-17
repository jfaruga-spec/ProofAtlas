import { mountMini, localMap } from './mini.js'
import { taskQueues, mapEdits } from './tasks.js'
import { icon, orbit } from './art.js'
import { translateLean, translateEndash } from './english.js'
import { arrange } from './layout.js'
import { draw, fit, locationFor, problemHue } from './graph.js'
import { snapshots, publish, changes, sourcePath, reservations, reviewTask } from './github.js'

const $ = selector => document.querySelector(selector)
const $$ = selector => [...document.querySelectorAll(selector)]
const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[ch])
const cap = text => text[0].toUpperCase()+text.slice(1)
const count = (n, singular, plural = singular+'s') => n+' '+(n === 1 ? singular : plural)
const engineName = e => e === 'endash' ? 'Endash' : 'Lean 4'
const option = (value,label,selected) => `<option value="${esc(value)}" ${value === selected ? 'selected' : ''}>${esc(label)}</option>`
const button = (id,label,style='') => `<button type="button" class="${style}" id="${id}">${label}</button>`
const modal = $('#modal')
const titles = {map:'Proof map',problems:'Problems',repository:'Repository',library:'Library',tasks:'Tasks'}
const kinds = ['theorem','lemma','subproof','proposition','definition']
const statusOf = id => state.sources[id] ? state.results[id]?.status || 'pending' : 'open'
const draftKey = 'proofatlas-v1'
let toastTimer
let view
let queue = 'prove'
let active = new Map()
let reviews = []
let refreshed = 0
let refreshing
let tasksError = false
let scopeId
let editing = false
let unmount
const scoped = () => view === 'problem' || view === 'subproblem'
const localEdits = () => mapEdits(original.atlas,state.atlas)
const localTask = () => ({kind:'revision',title:'Map edits on this device',id:'local',
  statement:localEdits().join(' · ') || 'Unsubmitted changes',dependencies:[],problemIds:[]})
function queues() {
  const drafts = books().filter(n => !state.reviews[n.id])
  return taskQueues(state.atlas,statusOf,ready,needsEnglish,drafts,
    $('#draftBar').hidden ? reviews : [localTask(),...reviews])
}
const roleNames = {contributor:'Contributor',librarian:'Librarian',creator:'Creator',mapmaker:'Map Maker'}
const roleFor = lane => ['prove','english'].includes(lane) ? 'contributor' : lane==='mapreview'?'librarian':lane
const roles = {
  mapreview: {title:'Librarian',tab:'Map reviews',action:'Inspect every changed file and the proposed layout at the reserved revision. Report a recommendation to an independent maintainer with write access.'},
  mapmaker: {title:'Map Maker',tab:'Organize map',action:'Arrange accepted proofs, connect related problems through shared verified lemmas and check the dependency graph. Submit only the updated atlas.json for review.'},
  prove: {title:'Prover',tab:'Prove',action:'Prove the assigned statement using its selected verifier.'},
  english: {title:'Writer',tab:'Write in English',action:'Write a faithful English proof from the verified source.'},
  librarian: {title:'Librarian',tab:'Review English',action:'Compare the draft to the verified formal source, correct it and assign a library category. Submit a review file.'},
  creator: {title:'Creator',tab:'Explore paths',action:'Study one existing problem, propose a new proof path and add connected, unproved lemmas to atlas.json in a pull request. Preserve existing nodes.'}
}
function normalize(data) {
  data.atlas.problems ??= []
  data.atlas.subproblems ??= []
  for (const n of data.atlas.nodes) {
    n.problemIds ??= []
    n.subproblemIds ??= []
  }
  data.reviews ??= {}
  data.draftHashes ??= {}
  data.trackedTexts ??= []
  arrange(data.atlas)
  return data
}
function getPreference(key) {
  try { return localStorage.getItem(key) }
  catch { return null }
}
function setPreference(key,value) {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key,value)
  } catch { /* Preferences are optional in restricted browsers. */ }
}

const clone = data => typeof structuredClone === 'function' ? structuredClone(data) : JSON.parse(JSON.stringify(data))
let latest
let original
let state
let repoURL
let pendingCommit = getPreference('awaiting')
let db
let edited = false

function openDrafts() {
  return new Promise((resolve,reject) => {
    const request = indexedDB.open(draftKey,1)
    request.onupgradeneeded = () => request.result.createObjectStore('local')
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new Error('Draft storage blocked'))
    request.onsuccess = () => {
      const connection = request.result
      try {
        const read = connection.transaction('local').objectStore('local').get(latest.repo)
        read.onsuccess = () => resolve({connection, saved:read.result})
        read.onerror = () => reject(read.error)
      } catch (error) { reject(error) }
    }
  })
}

function toast(message) {
  const box = $('#toast')
  box.textContent = message
  box.hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => box.hidden = true,4900)
}
function save() {
  edited = true
  const diff = changes(original,state)
  const dirty = diff.length > 0
  $('#draftBar').hidden = !diff.some(entry=>entry.path==='atlas.json')
  $('#github b').hidden = !dirty
  if (!db) return
  try {
    const tx = db.transaction('local','readwrite')
    const store = tx.objectStore('local')
    if (dirty || pendingCommit) store.put({state,original,pendingCommit},latest.repo)
    else store.delete(latest.repo)
    tx.onabort = storageWarning
  } catch { storageWarning() }
}

function storageWarning() {
  db = null
  if ($('#storageNote')) $('#storageNote').hidden = false
}

async function restoreDraft() {
  let timer
  try {
    const timeout = new Promise((_,reject) => {
      timer = setTimeout(()=>reject(new Error('Draft storage timed out')),2400)
    })
    const {connection,saved} = await Promise.race([openDrafts(),timeout])
    if (saved && (edited || modal.open && $('#save, #saveProblem, #publish'))) {
      connection.close()
      storageWarning()
      toast('A previous draft exists. Reload before editing to restore it.')
      return
    }
    db = connection
    if (saved && (!pendingCommit || latest.commit !== pendingCommit)) {
      const savedBase = normalize(saved.original)
      const savedState = normalize(saved.state)
      const dirty = changes(savedBase,savedState).length > 0
      $('#draftBar').hidden = !changes(savedBase,savedState).some(entry=>entry.path==='atlas.json')
      original = savedBase
      state = savedState
      pendingCommit = saved.pendingCommit || pendingCommit
      $('#github b').hidden = !dirty
      if (original.commit !== latest.commit && !pendingCommit) toast('GitHub has new changes. Review your draft in GitHub settings.')
      render()
      if (view === 'map') fit()
    } else {
      pendingCommit = null
      setPreference('awaiting',null)
      if (saved || edited) save()
    }
  } catch { storageWarning() }
  finally { clearTimeout(timer) }
  if (pendingCommit) watchBuild()
}

const category = id => state.atlas.categories.find(c => c.id === id)?.name || 'Uncategorized'
const node = id => state.atlas.nodes.find(n => n.id === id)
const problem = id => state.atlas.problems.find(p => p.id === id)
const memberships = n => (n.problemIds || []).map(id => problem(id)?.name).filter(Boolean)
const child = id => state.atlas.subproblems.find(p=>p.id === id)
const childrenOf = p => state.atlas.subproblems.filter(sub=>sub.problemId === p.id)
const childNodes = sub => state.atlas.nodes.filter(n=>n.subproblemIds.includes(sub.id))
const isPublished = n => n.kind === 'revision' ? n.id !== 'local'
  : ['problem','subproblem'].includes(n.kind)
  ? original.atlas[n.kind+'s'].some(p => p.id === n.id && p.name === n.title) && !pendingCommit
  : original.atlas.nodes.some(old => old.id === n.id && old.statement === n.statement && old.engine === n.engine && old.kind === n.kind && old.dependencies.join() === n.dependencies.join()) && original.sources[n.id] === state.sources[n.id] && original.english[n.id] === state.english[n.id] && !pendingCommit
const ready = n => n.kind !== 'definition' && !state.sources[n.id] && n.dependencies.every(id => node(id)?.kind === 'definition' || state.sources[id])
const needsEnglish = n => statusOf(n.id) === 'verified' && !state.english[n.id]
const books = () => state.atlas.nodes.filter(n => statusOf(n.id) === 'verified' && state.english[n.id])
const mark = n => n.kind === 'definition' ? 'Reference' : `<span class="status ${statusOf(n.id)}">${cap(statusOf(n.id))}</span>`
const levels = () => state.atlas.categories.slice().sort((a,b) => a.name.localeCompare(b.name))

function drawMap(list, regions) {
  const projected = new Map()
  for (const p of regions) {
    const children = childrenOf(p)
    const members = problemNodes(p)
    p.total = isInfo(p) ? (p.entries || []).length : members.length
    p.verified = members.filter(n=>statusOf(n.id)==='verified').length
    if (!children.length) continue
    const {bounds,groups,points} = localMap(children,members,p.positions)
    const factor = p.radius / bounds.radius
    const coords = item => ({x:p.x+(item.x-bounds.x)*factor,y:p.y+(item.y-bounds.y)*factor})
    p.children = groups.map(group=>({...group,...coords(group),radius:group.radius*factor}))
    for (const point of points) {
      // Shared proofs keep one global dot in the intersection of the parents.
      if (node(point.id).problemIds.length>1) continue
      projected.set(point.id,{...coords(point),areas:p.children.filter(c=>point.problemIds.includes(c.id)),factor,parent:p,bounds})
    }
  }
  draw(list.map(n => ({...n,...projected.get(n.id),status:statusOf(n.id)})), n =>
    `<span class="circle" aria-hidden="true"></span><span class="caption">${esc(n.title)}<small>${esc(category(n.categoryId))}</small></span>`,
    n => detail(node(n.id)), n => {
      if (n.parent) {
        const p = problem(n.parent.id)
        p.positions ??= {}
        p.positions[n.id] = {x:n.bounds.x+(n.x-p.x)/n.factor,y:n.bounds.y+(n.y-p.y)/n.factor}
      } else Object.assign(node(n.id),{x:n.x,y:n.y})
      arrange(state.atlas)
      save()
      render()
    }, regions, id => location.hash = circleLink(problem(id)||child(id)), moved => {
      const current = problem(moved.id)
      for (const n of state.atlas.nodes) {
        if (!n.problemIds.includes(moved.id)) continue
        n.x += (moved.x-current.x)/n.problemIds.length
        n.y += (moved.y-current.y)/n.problemIds.length
      }
      Object.assign(current,{x:moved.x,y:moved.y})
      arrange(state.atlas)
      save()
      render()
    }, editing, state.atlas.problems)
}

function problemNodes(p) {
  return state.atlas.nodes.filter(n => n.problemIds.includes(p.id))
}

const isInfo = group => group?.type === 'information'
const typeField = existing => `<label>Circle type<select id="circleType" ${existing?'disabled':''}>
  ${option('proof','Proof · lemmas and theorems',existing?.type)}
  ${option('information','Information · data and articles',existing?.type)}
  </select></label>`
const circleLink = group => '#'+(group.problemId?'subproblem':'problem')+'/'+group.id
const currentScope = () => view==='problem'?problem(scopeId):child(scopeId)
function setEditLabel(control) {
  control.innerHTML = icon('edit') + (editing?'Done editing':'Edit map')
  control.setAttribute('aria-pressed',String(editing))
  control.title = editing?'Finish arranging this draft':'Unlock circles and proof nodes'
  control.onclick = () => {
    editing = !editing
    render()
  }
}

function scopeTasks() {
  const panel = $('#scopeTasks')
  const rows = []
  const tasks = queues()
  for (const lane of ['prove','english','librarian','creator','mapmaker']) {
    for (const task of tasks[lane]) {
      if (!(view==='problem'?task.problemIds:task.subproblemIds).includes(scopeId)) continue
      if (active.has(lane+'/'+task.id)) continue
      rows.push({task,lane,available:isPublished(task)})
    }
  }
  panel.innerHTML = `<div class="scope-head"><h2>Available tasks</h2><small>${rows.filter(r=>r.available).length}</small></div>
    ${rows.map(({task,lane,available},i)=>`<button class="scope-row" data-task="${i}">
      <span><small>${roles[lane].tab} · ${roleNames[roleFor(lane)]}</small>${esc(task.title)}</span>
      <span class="take">${available?'Take task':'Local draft'}</span></button>`).join('') || '<p class="scope-note">No available tasks in this section.</p>'}
    ${rows.some(r=>!r.available)?'<p class="scope-note">Draft tasks become available after the map is approved and published.</p>':''}`
  for (const el of panel.querySelectorAll('[data-task]')) {
    const {task,lane} = rows[el.dataset.task]
    el.onclick = () => ['problem','subproblem'].includes(task.kind)?problemTask(task,lane):detail(node(task.id))
  }
}

function renderScope() {
  const container = $('#scope')
  const group = currentScope()
  if (!group) {
    container.innerHTML = '<div class="crumb"><a href="#problems">← Problems</a></div><h2>This circle is unavailable.</h2>'
    return
  }
  const sub = view==='subproblem'
  const parent = sub?problem(group.problemId):group
  const info = isInfo(group)
  const children = childrenOf(parent)
  const members = sub?childNodes(group):problemNodes(group)
  const verified = members.filter(n=>statusOf(n.id)==='verified')
  const library = verified.filter(n=>['lemma','theorem'].includes(n.kind))
  const description = group.statement || node(group.goalId)?.statement
  const label = info?'Information':sub?'Subproblem':'Problem'
  document.title = group.name + ' · ProofAtlas'
  container.innerHTML = `<div class="crumb"><a href="#problems">Problems</a>
    ${sub?' / <a href="'+circleLink(parent)+'">'+esc(parent.name)+'</a>':''} / ${label}</div>
    <div class="scope-title"><h1>${esc(group.name)}</h1><div>
      ${button('editProblem',icon('edit')+'Edit '+(info?'circle':label.toLowerCase()))}
      ${info?button('addEntry',icon('plus')+'Add entry','yellow'):button('newMember',icon('plus')+'Add node','yellow')}
    </div></div>
    ${sub || info ? '<div class="scope-description"><h3>Description</h3><div class="reading">'+esc(description || 'No description yet.')+'</div></div>' :
      (description?'<div class="scope-description reading">'+esc(description)+'</div>':'')}
    ${info?'':`<div class="scope-grid ${sub?'subpage':''}">
      ${sub ? `<section class="pane"><div class="scope-head"><h2>Lemma library</h2><small>${library.length}</small></div>
        ${library.map(n=>`<button class="scope-row" data-member="${n.id}"><span><small>${cap(n.kind)} · ${engineName(n.engine)}${state.english[n.id]?' · English':''}</small>${esc(n.title)}</span>${mark(n)}</button>`).join('') ||
          '<p class="scope-note">Verified lemmas and theorems will appear here with their sources and English proofs.</p>'}</section>` :
        `<section class="pane map-pane">
          <div class="scope-head"><h2>Proof map</h2><span>${count(members.length,'node')} · ${verified.length} verified</span>
          ${button('miniEdit','Edit map')}</div>
          <div id="mini"></div>
        </section>`}
      <div class="scope-sidebar">
        ${sub?'':`<section class="pane">
          <div class="scope-head"><h2>Subproblems</h2>${button('addSubproblem',icon('plus')+'Add subcircle')}</div>
          ${children.map(item=>`<a class="scope-row" href="${circleLink(item)}"><span>
            <small>${isInfo(item)?'Information · '+count(item.entries?.length||0,'entry','entries'):'Proof · '+count(childNodes(item).length,'node')}</small>
            ${esc(item.name)}</span><b>→</b></a>`).join('') ||
          '<p class="scope-note">Add a proof or information circle inside this problem.</p>'}
        </section>`}
        <section class="pane" id="scopeTasks"></section>
      </div>
    </div>
    ${members.length ? `<details class="scope-nodes"><summary>All proof nodes · ${members.length}</summary>
      ${members.map(n=>`<button class="scope-row" data-member="${n.id}"><span>${esc(n.title)}${n.id===parent.goalId?' · Main goal':''}</span>${mark(n)}</button>`).join('')}</details>` : ''}
    `}
    ${sub?'':'<button id="showGroup" class="plain">View on global map ↗</button>'}`
  $('#editProblem').onclick = () => sub ? subproblemEditor(parent,group) : problemEditor(group)
  if (!sub) $('#showGroup').onclick = () => {
    window.addEventListener('hashchange', () => {
      $('#problemFilter').value = parent.id
      render()
      fit()
    }, {once:true})
    location.hash = 'map'
  }
  if (info) return renderEntries(group)
  $('#newMember').onclick = () => edit(null,null,parent.id,sub?group.id:null)
  for (const el of container.querySelectorAll('[data-member]')) el.onclick = () => detail(node(el.dataset.member))
  scopeTasks()
  if (sub) return
  setEditLabel($('#miniEdit'))
  const addSubproblem = () => subproblemEditor(parent)
  $('#addSubproblem').onclick = addSubproblem
  unmount = mountMini($('#mini'),{
    problem:parent,subproblems:children,nodes:members.map(n=>({...n,status:statusOf(n.id)})),
    editing,positions:parent.positions,addSubproblem,
    openSubproblem:id=>location.hash='subproblem/'+id,
    openNode:id=>detail(node(id)),
    moveSubproblem(id,x,y,placements) {
      if (!editing) return
      Object.assign(child(id),{x,y})
      if (placements) Object.assign(parent.positions ??= {},placements)
      save()
    },
    moveNode(id,x,y) {
      if (!editing) return
      parent.positions ??= {}
      parent.positions[id] = {x,y}
      save()
    }
  })
}

function renderEntries(group) {
  const entries = group.entries || []
  const pane = document.createElement('section')
  pane.className = 'pane entries'
  pane.innerHTML = `<div class="scope-head"><h2>Information</h2><small>${entries.length}</small></div>
    ${entries.map((entry,i)=>`<article>
      <div><small>${esc(cap(entry.kind))}</small><h3>${esc(entry.title)}</h3></div>
      <button data-entry="${i}">Edit entry</button>
      <div class="reading">${esc(entry.text)}</div>
      ${/^https?:\/\//i.test(entry.url)?'<a rel="noopener noreferrer" target="_blank" href="'+esc(entry.url)+'">Open source ↗</a>':''}
    </article>`).join('') || '<p class="scope-note">Add an article, note or dataset to this circle.</p>'}`
  $('#scope').append(pane)
  $('#addEntry').onclick = () => entryEditor(group)
  for (const el of pane.querySelectorAll('button')) el.onclick = () => entryEditor(group,entries[el.dataset.entry])
}

function entryEditor(group,entry) {
  show(entry?'Edit entry':'Add entry',`
    <label>Type<select id="entryKind">${['note','data','article'].map(k=>option(k,cap(k),entry?.kind)).join('')}</select></label>
    <label>Title<input id="entryTitle" autofocus value="${esc(entry?.title)}"></label>
    <label>Content<textarea id="entryText" rows="8">${esc(entry?.text)}</textarea></label>
    <label>Source URL (optional)<input type="url" id="entryURL" value="${esc(entry?.url)}" placeholder="https://"></label>
    <p id="error" class="error" hidden></p>`,
    (entry?button('deleteEntry','Delete','danger plain left'):'')+button('saveEntry','Save entry','yellow'))
  function finish() { save(); modal.close(); render() }
  $('#saveEntry').onclick = () => {
    const title = $('#entryTitle').value.trim(), text = $('#entryText').value.trim()
    const url = $('#entryURL').value.trim()
    if (!title || !(text || url)) return fail('Enter a title and content or a source URL.')
    if (url && (!/^https?:\/\//i.test(url) || !$('#entryURL').checkValidity())) return fail('Enter a full HTTP or HTTPS URL.')
    const record = entry || {}
    Object.assign(record,{kind:$('#entryKind').value,title,text,url})
    if (!entry) (group.entries ??= []).push(record)
    finish()
  }
  if (entry) $('#deleteEntry').onclick = () => {
    if (!confirm('Remove this entry?')) return
    group.entries = group.entries.filter(item=>item!==entry)
    finish()
  }
}
function subproblemEditor(parent,existing) {
  const members = problemNodes(parent)
  show(existing?'Edit subcircle':'Add subcircle',`
    <p class="note">Inside ${esc(parent.name)}</p>
    ${typeField(existing)}
    <label>Name<input id="subName" autofocus value="${esc(existing?.name)}"></label>
    <label>Description<textarea id="subStatement" rows="4">${esc(existing?.statement)}</textarea></label>
    ${members.length?`<div id="subMembers"><h3>Proof nodes</h3><div class="members">${members.map(n=>`<label class="check">
      <input type="checkbox" value="${n.id}" ${n.subproblemIds.includes(existing?.id)?'checked':''}>${esc(n.title)}</label>`).join('')}</div></div>`:''}
    <p id="error" class="error" hidden></p>`,
    (existing?button('deleteSub','Remove circle','danger plain left'):'')+button('saveSub','Save circle','yellow'))
  const type = $('#circleType')
  type.onchange = () => { if ($('#subMembers')) $('#subMembers').hidden = type.value==='information' }
  type.onchange()
  $('#saveSub').onclick = () => {
    const name = $('#subName').value.trim()
    const children = childrenOf(parent)
    if (!name || children.some(item=>item!==existing && item.name.toLowerCase()===name.toLowerCase())) return fail('Enter a unique name within this problem.')
    const index = children.length
    const record = existing || {id:crypto.randomUUID(),problemId:parent.id,type:type.value,
      x:index%3*450,y:Math.floor(index/3)*460,radius:210}
    if (!existing) {
      while (children.some(other=>Math.hypot(other.x-record.x,other.y-record.y)<160)) record.x += 450
      state.atlas.subproblems.push(record)
    }
    record.name = name
    record.statement = $('#subStatement').value.trim()
    const selected = new Set($$('#subMembers input:checked').map(el=>el.value))
    for (const n of members) {
      const was = n.subproblemIds.includes(record.id)
      if (was===selected.has(n.id)) continue
      if (was) n.subproblemIds = n.subproblemIds.filter(id=>id!==record.id)
      else n.subproblemIds.push(record.id)
      if (parent.positions) delete parent.positions[n.id]
    }
    save()
    modal.close()
    render()
  }
  if (existing) $('#deleteSub').onclick = () => {
    if (!confirm('Remove this circle and its information entries? Proof nodes will stay in the parent problem.')) return
    state.atlas.subproblems = state.atlas.subproblems.filter(item=>item!==existing)
    cleanup()
    modal.close()
    location.hash = circleLink(parent)
  }
}


function renderProblems() {
  const search = $('#query').value.toLowerCase().trim()
  const open = state.atlas.problems.filter(p => !p.goalId || statusOf(p.goalId) !== 'verified')
  const visible = open.filter(p => [p.name,p.statement,node(p.goalId)?.title].join(' ').toLowerCase().includes(search))
  $('#stats').textContent = count(open.length,'open problem')
  const listing = $('#listing')
  listing.hidden = false
  listing.replaceChildren()
  for (const p of visible) {
    const members = problemNodes(p).filter(n => n.kind !== 'definition')
    const verified = members.filter(n => statusOf(n.id) === 'verified').length
    const row = document.createElement('a')
    row.className = 'open-problem'
    row.innerHTML = `<span>${esc(p.name)}<small>${esc(p.statement || node(p.goalId)?.statement)}</small></span>
      <span class="progress-label">${isInfo(p)?'Information · '+count(p.entries?.length||0,'entry','entries'):count(childrenOf(p).length,'subcircle')+' · '+verified+' of '+count(members.length,'proof')+' verified'} →</span>`
    row.href = '#problem/'+p.id
    listing.append(row)
  }
  const empty = $('#empty')
  empty.hidden = visible.length > 0
  if (visible.length) return
  const heading = search ? 'No matches' : 'No open problems yet'
  const description = search ? 'Try another problem name or statement.' : 'Add a main question and connect its lemmas on the proof map.'
  const action = search ? button('reset','Clear search') : button('firstProblem',icon('plus')+'Add first problem')
  empty.innerHTML = '<div class="empty-icon">'+icon('problems')+'</div><h2>'+heading+'</h2><p>'+description+'</p>'+action
  if (search) $('#reset').onclick = clearFilters
  else $('#firstProblem').onclick = () => problemEditor()
}

function render() {
  unmount?.()
  unmount = null
  if (scoped()) return renderScope()
  $('#editMap').hidden = view !== 'map'
  if (view === 'problems') return renderProblems()
  setEditLabel($('#editMap'))
  const {nodes,problems} = state.atlas
  const filter = $('#category').value
  const problemFilter = $('#problemFilter').value
  const status = $('#status').value
  const search = $('#query').value.toLowerCase().trim()
  const tasks = queues()
  const {prove:open,english,librarian:drafts} = tasks
  const creating = view === 'tasks' && ['creator','mapmaker','mapreview'].includes(queue)
  const candidates = view === 'library' ? books() : view === 'tasks' ? tasks[queue] : nodes
  const heading = n => creating ? (queue==='mapreview'?'Map reviews':n.kind==='problem'?'Problems':'Subproblems') : view === 'library' && state.reviews[n.id]
    ? state.reviews[n.id].category : category(n.categoryId)
  const headings = [...new Set(candidates.map(heading))].sort((a,b) => a.localeCompare(b))
  $('#category').innerHTML = option('','All categories') + headings.map(name => option(name,name,filter)).join('')
  $('#problemFilter').innerHTML = option('','All problems')+problems.map(p=>option(p.id,p.name,problemFilter)).join('')
  $('#category').parentElement.hidden = $('#status').parentElement.hidden = creating
  $('#problemFilter').parentElement.hidden = creating && queue==='mapreview'
  const list = candidates.filter(n =>
    (!filter || heading(n) === filter) && (!status || statusOf(n.id) === status)
    && (!problemFilter || n.problemIds.includes(problemFilter))
    && [n.title,n.kind,n.statement,heading(n),...memberships(n),state.english[n.id],state.reviews[n.id]?.english].join(' ').toLowerCase().includes(search))
  const regions = problems.map((p,i) => ({...p,hue:problemHue(i)})).filter(p =>
    (!problemFilter || p.id === problemFilter) && ((!search && !filter && !status)
    || list.some(n => n.problemIds.includes(p.id)) || (search && p.name.toLowerCase().includes(search))))
  const checked = nodes.filter(n => statusOf(n.id) === 'verified').length
  const stats = {
    map:[count(nodes.length,'node'),count(problems.length,'problem'),checked+' verified'],
    repository:[count(nodes.length,'entry','entries'),count(levels().length,'category','categories')],
    library:[count(books().length,'English proof'),drafts.length+' awaiting review'],
    tasks:[open.length+' to prove',english.length+' to write in English', (drafts.length+tasks.mapreview.length)+' to review']
  }
  $('#stats').innerHTML = stats[view].map(s => '<span>'+s+'</span>').join('')
  const filterCount = [filter,status,problemFilter].filter(Boolean).length
  $('#filters span').textContent = 'Filters' + (filterCount ? ' · '+filterCount : '')
  const listing = $('#listing')
  const empty = $('#empty')
  listing.hidden = view === 'map'
  empty.hidden = !!list.length || (view === 'map' && !!regions.length)
  if (view === 'map') {
    drawMap(list,regions)
  } else {
    listing.innerHTML = ''
    if (view === 'tasks') {
      const selectedRole = roleFor(queue)
      const tabs = Object.entries(roleNames).map(([id,title]) => {
        const size = id === 'contributor' ? open.length+english.length : id==='librarian' ? drafts.length+tasks.mapreview.length : tasks[id].length
        return button(id,title+' · '+size,selectedRole===id?'active':'')
      }).join('')
      listing.innerHTML = '<div class="tabs">'+tabs+'</div>'
      if (['contributor','librarian'].includes(selectedRole)) {
        const lanes = selectedRole==='contributor'?['prove','english']:['librarian','mapreview']
        listing.insertAdjacentHTML('beforeend','<div class="tabs sub">'+
          lanes.map(id=>button(id,roles[id].tab+' · '+tasks[id].length,id===queue?'active':'')).join('')+'</div>')
      }
      for (const el of listing.querySelectorAll('button')) {
        el.onclick = () => { queue = el.id === 'contributor' ? 'prove' : el.id; clearFilters() }
      }
      const actions = document.createElement('div')
      actions.className = 'task-actions'
      actions.innerHTML = button('nextTask','Take next task','dark') + button('inviteRole',icon('agent')+'Invite agent')
      listing.firstElementChild.append(actions)
      $('#nextTask').onclick = () => reserve(null,queue)
      $('#inviteRole').onclick = () => agent(null,queue)
    }
    const grouped = new Map()
    for (const n of list) {
      const key = heading(n)
      if (!grouped.has(key)) grouped.set(key,[])
      grouped.get(key).push(n)
    }
    for (const name of headings) {
      if (!grouped.has(name)) continue
      const group = grouped.get(name).sort((a,b) => a.title.localeCompare(b.title))
      const section = document.createElement('section')
      section.className = 'group'
      section.innerHTML = `<h3>${icon(view === 'library' ? 'book':'repo')} ${esc(name)} <small>${group.length}</small></h3>`
      for (const n of group) {
        const row = document.createElement('button')
        row.className = 'row'
        const taskStatus = isPublished(n) ? active.get(queue+'/'+n.id) || 'Available' : 'Local draft'
        const deps = n.dependencies.map(id => node(id)?.title).join(', ')
        const label = view === 'library' ? (state.reviews[n.id] ? 'Reviewed' : 'Awaiting review') : taskStatus
        const tags = !creating ? memberships(n).map(name=>'<span class="problem-tag">'+esc(name)+'</span>').join('') : ''
        row.innerHTML = `<span>${esc(n.title)}<small>${esc(n.statement)}${deps && view === 'repository' ? '<br>Uses ' + esc(deps):''}</small>${tags}</span><small class="type">${cap(n.kind)}</small><small class="language">${creating?'':engineName(n.engine)}</small>${view !== 'repository' ? '<small>'+label+'</small>' : mark(n)}`
        row.onclick = () => creating ? problemTask(n) : detail(n)
        section.append(row)
      }
      listing.append(section)
    }
  }
  if (!empty.hidden) {
    const sections = {
      map:['Start your proof map','Add your first theorem, lemma or subproof to begin mapping connections.'],
      repository:['Your repository is empty','Nodes on the map appear here, grouped by category.'],
      library:['No English proofs yet','Verified proofs appear here once an editor has written the argument in English.'],
      tasks:queue==='mapreview' ? (tasksError ? ['Map reviews unavailable','Check open pull requests on GitHub.'] : [refreshing ? 'Checking GitHub…' : 'No map edits waiting','Submitted changes to any map will appear here.']) :
        queue==='mapmaker' ? ['No verified proofs to arrange','Map Maker tasks open when a problem and a verified proof are available.'] :
        queue==='creator' ? ['No problems to explore','Create a problem on the map before inviting a Creator.'] :
        queue==='librarian' ? ['No drafts awaiting review','A Librarian checks each English draft against its verified source and assigns a category.'] :
        queue==='prove' ? ['No tasks to prove','A task opens when a node has a statement and its prerequisites are ready.'] :
        ['No proofs awaiting an editor','Verified Lean 4 and Endash proofs open a separate English writing task.']
    }
    const filtered = search || filter || status || problemFilter
    const [title,sub] = filtered ? ['No matches','Try another search or clear the filters.'] : sections[view]
    const art = !filtered && view === 'map' ? orbit() : '<div class="empty-icon">'+icon(filtered?'search':view === 'library'?'book':view==='tasks'?'tasks':'repo')+'</div>'
    const action = filtered ? button('reset','Clear filters') : ['map','repository'].includes(view) ? button('first',icon('plus')+'Add first node') : button('back','View proof map')
    empty.innerHTML = art+'<h2>'+title+'</h2><p>'+sub+'</p>'+action
    if ($('#first')) $('#first').onclick = () => edit()
    if ($('#reset')) $('#reset').onclick = clearFilters
    if ($('#back')) $('#back').onclick = () => location.hash = 'map'
  }
}

function clearFilters() {
  $('#problemFilter').value = $('#category').value = $('#query').value = $('#status').value = ''
  toggleFilters(false)
  render()
  if (view === 'map') fit()
}
function route() {
  const [page,id] = location.hash.slice(1).split('/')
  view = Object.hasOwn(titles,page) || ['problem','subproblem'].includes(page) ? page : 'map'
  scopeId = id
  editing = false
  document.title = (titles[view] || 'Problems') + ' · ProofAtlas'
  $('.titlebar h1').textContent = titles[view] || ''
  $('#workspace').hidden = $('.titlebar').hidden = scoped()
  $('#scope').hidden = !scoped()
  $('#scope').replaceChildren()
  window.scrollTo(0,0)
  $('#workspace').className = view
  $('#query').placeholder = 'Search '+({map:'nodes',problems:'problems',tasks:'tasks',library:'proofs',repository:'entries'})[view]+'…'
  $('#query').setAttribute('aria-label',$('#query').placeholder)
  $('.controls').hidden = ['tasks','library'].includes(view)
  $('#newProblem').hidden = view !== 'problems'
  $('#manage').hidden = $('#new').hidden = $('.picker').hidden = $('#filters').hidden = view === 'problems'
  $$('nav a').forEach(link => {
    const selected = link.dataset.view === (scoped()?'problems':view)
    link.classList.toggle('active',selected)
    if (selected) link.setAttribute('aria-current','page')
    else link.removeAttribute('aria-current')
  })
  modal.close()
  clearFilters()
  if (view === 'tasks' || scoped()) refreshTasks()
}

function refreshTasks() {
  if (refreshing || Date.now()-refreshed<30000) return
  refreshing = reservations(latest.repo).then(result=>{
    active = result.active
    reviews = result.reviews
    tasksError = false
    refreshed = Date.now()
  }).catch(()=>{
    tasksError = true
    toast('Live tasks unavailable. Check GitHub before claiming work.')
  }).finally(()=>{
    refreshing = null
    if (view==='tasks') render()
    else if (scoped() && $('#scopeTasks')) scopeTasks()
  })
}

function show(title,body,foot='',wide=false) {
  modal.className = wide ? 'wide' : ''
  modal.innerHTML = `<div class="bar"><h2 id="modal-title">${esc(title)}</h2><button class="plain" id="close" type="button" aria-label="Close">${icon('close')}</button></div><div class="body">${body}</div>${foot?'<div class="foot">'+foot+'</div>':''}`
  $('#close').onclick = () => modal.close()
  if (!modal.open) modal.showModal()
  modal.scrollTop = 0
  modal.querySelector('[autofocus]')?.focus()
}

function manage() {
  const rows = state.atlas.problems.map((p,i) => {
    const total = state.atlas.nodes.filter(n=>n.problemIds.includes(p.id)).length
    const hue = problemHue(i)
    return `<button data-problem="${p.id}"><i style="border-color:hsl(${hue} 72% 45%);background:hsl(${hue} 90% 85%)"></i>${esc(p.name)}<small>${count(total,'node')}</small></button>`
  }).join('')
  show('Problems',`<p>Choose Edit map and drag the large circles to move or overlap them. Assign a lemma to several problems to place it in their intersection.</p>
    ${rows ? '<div class="problem-list">'+rows+'</div>' : ''}`,button('createProblem',icon('plus')+'Add problem','yellow'))
  $$('#modal [data-problem]').forEach(el => el.onclick = () => problemEditor(problem(el.dataset.problem)))
  $('#createProblem').onclick = () => problemEditor()
}

function problemEditor(p) {
  const {nodes,problems} = state.atlas
  const members = nodes.map(n => `<label class="check"><input type="checkbox" value="${n.id}" ${p && n.problemIds.includes(p.id) ? 'checked':''}>${esc(n.title)} · ${cap(n.kind)}</label>`).join('')
  show(p ? 'Edit problem':'Add problem',`
    ${typeField(p)}
    <label>Problem name<input id="problemName" autofocus value="${esc(p?.name)}" placeholder="Name this problem"></label>
    <label>Problem statement (optional)<textarea id="problemStatement" rows="4" placeholder="What remains to be proved?">${esc(p?.statement)}</textarea></label>
    <div id="problemMembers">
    ${nodes.some(n => n.kind !== 'definition') ? `<label>Main goal (optional)
      <select id="goal">${option('','No goal selected')}${nodes.filter(n=>n.kind!=='definition').map(n=>option(n.id,n.title,p?.goalId)).join('')}</select>
      <small>A verified goal closes this problem. Its circle stays on the map.</small></label>` : ''}
    ${members?'<div><h3>Nodes in this problem</h3><div class="members">'+members+'</div></div>':'<p class="note">Select this problem when adding a node. A node can belong to several problems.</p>'}
    ${p ? button('addMember',icon('plus')+'Add a node to this problem'):''}</div>
    <p id="error" class="error" hidden></p>`,
    (p?button('ungroup','Remove circle','danger left plain'):'')+button('allProblems','Back')+button('saveProblem','Save problem','yellow'))
  $('#circleType').onchange = () => $('#problemMembers').hidden = $('#circleType').value==='information'
  $('#circleType').onchange()
  $('#allProblems').onclick = () => {
    if (view === 'map') manage()
    else modal.close()
  }
  const goal = $('#goal')
  if (goal) {
    goal.onchange = () => {
      for (const check of $$('.members input')) {
        if (check.value === goal.value) check.checked = true
      }
    }
    $$('.members input').forEach(check => check.onchange = () => {
      if (!check.checked && goal.value === check.value) goal.value = ''
    })
  }
  const submit = addMember => {
    const name = $('#problemName').value.trim()
    if (!name) return fail('Enter a problem name.')
    if (problems.some(item=>item !== p && item.name.toLowerCase()===name.toLowerCase())) return fail('This problem name is already in use.')
    const index = problems.length
    const current = p || { id:crypto.randomUUID(), type:$('#circleType').value, x:index%3*320, y:Math.floor(index/3)*350, radius:210 }
    if (!p) {
      while (problems.some(other => Math.hypot(current.x-other.x,current.y-other.y)<160)) current.x += 320
      problems.push(current)
    }
    current.name = name
    current.statement = $('#problemStatement').value.trim()
    if (!isInfo(current) && goal?.value) current.goalId = goal.value
    else delete current.goalId
    const selected = new Set(isInfo(current) ? [] : $$('.members input:checked').map(el=>el.value))
    for (const n of nodes) {
      if (selected.has(n.id) && !n.problemIds.includes(current.id)) n.problemIds.push(current.id)
      if (!selected.has(n.id)) n.problemIds = n.problemIds.filter(id=>id!==current.id)
    }
    cleanup()
    clearFilters()
    if (addMember) edit(null,null,current.id)
    else {
      modal.close()
      toast(current.goalId && statusOf(current.goalId) === 'verified'
        ? 'Goal verified. This problem is now closed.'
        : 'Circle saved locally. Submit it for review to share it.')
    }
  }
  $('#saveProblem').onclick = () => submit(false)
  if (p) {
    $('#addMember').onclick = () => submit(true)
    $('#ungroup').onclick = () => {
      if (!confirm('Remove this circle, its subcircles and their information entries? All proof nodes will be kept.')) return
      state.atlas.problems = problems.filter(item => item.id !== p.id)
      for (const n of nodes) n.problemIds = n.problemIds.filter(id => id !== p.id)
      state.atlas.subproblems = state.atlas.subproblems.filter(item=>item.problemId!==p.id)
      cleanup()
      clearFilters()
      modal.close()
      if (scoped()) location.hash = 'problems'
    }
  }
}

function problemTask(n,lane=queue) {
  if (n.id==='local') return github()
  const available = isPublished(n) && !active.has(lane+'/'+n.id)
  const review = n.kind==='revision'
  const members = review ? [] : n.kind==='subproblem' ? childNodes(n) : problemNodes(n)
  show(n.title,`
    <p>${esc(roles[lane].action)}</p>
    ${review ? '<a href="'+repoURL+'/pull/'+n.id+'/files" target="_blank" rel="noopener">Inspect changes on GitHub ↗</a>' :
      '<p class="note">'+count(members.length,'existing node')+' · <a href="#'+n.kind+'/'+n.id+'">Open '+n.kind+'</a></p>'}
    ${members.length ? '<ul>'+members.map(item=>'<li>'+esc(item.title)+'</li>').join('')+'</ul>' : ''}
    ${available ? button('take','Take task')+button('claim',icon('agent')+'Invite '+roleNames[roleFor(lane)],'dark') :
    '<p class="notice">'+(active.get(lane+'/'+n.id) || 'Submit the draft for review before inviting an agent.')+'</p>'}`)
  if (available) {
    $('#take').onclick = () => reserve(n,lane)
    $('#claim').onclick = () => agent(n,lane)
  }
}

function edit(existing,dependency,problemId,subproblemId) {
  const n = existing || {title:'',kind:dependency?'subproof':'theorem',statement:'',engine:$('#engine').value,
    dependencies:dependency?[dependency.id]:[],categoryId:dependency?.categoryId || levels().find(c=>c.name === $('#category').value)?.id,
    subproblemIds:dependency?.subproblemIds || [subproblemId].filter(Boolean),
    problemIds:dependency?.problemIds || [problemId || $('#problemFilter').value].filter(id=>id && !isInfo(problem(id)))}
  const parents = state.atlas.problems.filter(p=>!isInfo(p))
  const children = state.atlas.subproblems.filter(p=>!isInfo(p))
  const linkable = state.atlas.nodes.filter(item => item.id !== n.id)
  const opts = levels().map(c => option(c.id,c.name,n.categoryId)).join('')
  show(existing?'Edit node':'Add node',`
    <label>Title<input id="name" required autofocus placeholder="Name this node" value="${esc(n.title)}"></label>
    <div class="two"><label>Type<select id="kind">${kinds.map(k=>option(k,cap(k),n.kind)).join('')}</select></label>
    <label>Category<select id="group">${opts}<option value="">+ New category</option></select></label></div>
    <label id="categoryName">New category name<input id="newCategory" placeholder="Category name"></label>
    ${parents.length ? `<div><h3>Problems</h3><div class="members">${parents.map(p=>`<label class="check"><input type="checkbox" value="${p.id}" ${n.problemIds.includes(p.id)?'checked':''}>${esc(p.name)}</label>`).join('')}</div></div>`:''}
    <div id="subSelect" hidden><h3>Subproblems</h3><div class="members sub-members">${children.map(p=>`<label class="check"><input type="checkbox" value="${p.id}" data-parent="${p.problemId}" ${n.subproblemIds.includes(p.id)?'checked':''}>${esc(p.name)} · ${esc(problem(p.problemId).name)}</label>`).join('')}</div></div>
    <label>Statement<textarea id="statement" rows="3" placeholder="State the claim and its hypotheses.">${esc(n.statement)}</textarea></label>
    ${linkable.length ? `<details ${n.dependencies.length?'open':''}><summary>Depends on · ${n.dependencies.length}</summary><div class="deps">${linkable.map(item=>`<label class="check"><input type="checkbox" value="${esc(item.id)}" ${n.dependencies.includes(item.id)?'checked':''}>${esc(item.title)} · ${esc(category(item.categoryId))}</label>`).join('')}</div></details>`:''}
    <div id="formal"><label>Verifier<select id="proofEngine">${option('lean','Lean 4',n.engine)}${option('endash','Endash',n.engine)}</select></label>
    <p class="note" style="margin:10px 0">Leave the source blank to open a task. GitHub Actions checks a submitted proof after publication.</p>
    <label>Proof source (optional)<textarea class="code" spellcheck="false" rows="5" id="code" placeholder="Enter a named, top-level theorem.">${esc(state.sources[n.id])}</textarea></label></div>
    <p class="error" id="error" hidden></p>`,
    (existing?button('delete','Delete','plain left danger'):'')+button('cancel','Cancel')+button('save','Save node','yellow'),true)
  const chosenParents = () => $$('.members:not(.sub-members) input:checked').map(el=>el.value)
  function showChildren() {
    const ids = chosenParents()
    for (const el of $$('.sub-members input')) el.parentElement.hidden = !ids.includes(el.dataset.parent)
    $('#subSelect').hidden = !$('.sub-members label:not([hidden])')
  }
  $$('.members:not(.sub-members) input').forEach(el=>el.onchange=showChildren)
  showChildren()
  $('#group').onchange = () => $('#categoryName').hidden = !!$('#group').value
  $('#group').onchange()
  $('#kind').onchange = () => $('#formal').hidden = $('#kind').value === 'definition'
  $('#kind').onchange()
  $('#cancel').onclick = () => modal.close()
  if (existing) $('#delete').onclick = () => remove(n)
  $('#save').onclick = () => {
    const title = $('#name').value.trim()
    const statement = $('#statement').value.trim()
    const kind = $('#kind').value
    const engine = $('#proofEngine').value
    const categoryName = $('#newCategory').value.trim()
    const deps = $$('.deps input:checked').map(el => el.value)
    const source = kind === 'definition' ? '' : $('#code').value
    if (!title || !statement || (!$('#group').value && !categoryName)) return fail('Enter a title, category and statement.')
    const seen = new Set()
    function reaches(id) {
      if (id === n.id) return true
      if (seen.has(id)) return false
      seen.add(id)
      return node(id).dependencies.some(reaches)
    }
    if (deps.some(reaches)) return fail('This would create a circular dependency.')
    const changed = (state.sources[n.id] || '') !== source || n.engine !== engine
    if (existing && state.sources[n.id] && changed && !confirm('Changing this source clears its check and English explanation. Continue?')) return
    const groups = state.atlas.categories
    let categoryId = $('#group').value || groups.find(c=>c.name.toLowerCase()===categoryName.toLowerCase())?.id
    if (!categoryId) {
      categoryId = crypto.randomUUID()
      groups.push({id:categoryId,name:categoryName})
    }
    const problemIds = chosenParents()
    const subproblemIds = $$('.sub-members label:not([hidden]) input:checked').map(el=>el.value)
    for (const p of parents) {
      if (!p.positions || !n.id) continue
      if (childrenOf(p).some(c=>n.subproblemIds.includes(c.id)!==subproblemIds.includes(c.id))) delete p.positions[n.id]
    }
    const record = existing || {id:crypto.randomUUID(),...(problemIds.length ? {} : locationFor(state.atlas.nodes,state.atlas.problems))}
    Object.assign(record,{title,statement,kind,engine,categoryId,problemIds,subproblemIds,dependencies:deps})
    if (!existing) state.atlas.nodes.push(record)
    if (changed) {
      delete state.results[record.id]
      delete state.english[record.id]
      delete state.reviews[record.id]
      delete state.draftHashes[record.id]
    }
    if (source.trim()) state.sources[record.id] = source
    else delete state.sources[record.id]
    cleanup()
    modal.close()
    if (!scoped() && !['map','repository','problems'].includes(view)) location.hash = 'map'
    else clearFilters()
    toast(db ? 'Draft saved on this device. Open GitHub to share it.' : 'Draft kept in this tab. Submit or download it before leaving.')
  }
}
function cleanup() {
  for (const n of state.atlas.nodes) {
    n.subproblemIds = n.subproblemIds.filter(id=>n.problemIds.includes(child(id)?.problemId))
  }
  for (const p of state.atlas.problems) {
    for (const id of Object.keys(p.positions || {})) {
      if (!node(id)?.problemIds.includes(p.id)) delete p.positions[id]
    }
  }
  for (const p of state.atlas.problems) {
    if (!p.goalId) continue
    const goal = node(p.goalId)
    if (!goal || goal.kind === 'definition' || !goal.problemIds.includes(p.id)) delete p.goalId
  }
  arrange(state.atlas)
  const used = new Set(state.atlas.nodes.map(n => n.categoryId))
  state.atlas.categories = state.atlas.categories.filter(c => used.has(c.id))
  save()
}
function fail(message) {
  $('#error').hidden = false
  $('#error').textContent = message
  $('#error').scrollIntoView({block:'nearest'})
}
function remove(n) {
  show('Delete node?',`<p>Remove “${esc(n.title)}”, its proof, its English explanation and links to other nodes from this map?</p>`,button('cancel','Cancel')+button('remove','Delete node','danger'))
  $('#cancel').onclick = () => edit(n)
  $('#remove').onclick = () => {
    state.atlas.nodes = state.atlas.nodes.filter(item => item.id!==n.id)
    for (const item of state.atlas.nodes) item.dependencies = item.dependencies.filter(id => id!==n.id)
    for (const group of [state.sources,state.results,state.english,state.reviews,state.draftHashes]) delete group[n.id]
    cleanup()
    modal.close()
    clearFilters()
  }
}

function detail(n) {
  const {id} = n
  const source = state.sources[id]
  const review = state.reviews[id]
  const prose = review?.english || state.english[id]
  const checked = statusOf(id) === 'verified'
  const result = state.results[id]
  const canClaim = (ready(n) || needsEnglish(n) || (checked && prose && !review)) && isPublished(n)
  const task = needsEnglish(n) ? 'english' : prose ? 'librarian' : 'prove'
  const reservation = active.get(task+'/'+id)
  const references = (ids,heading) => !ids.length ? '' : '<div><h3>'+heading+'</h3><div class="tabs">'+ids.map(key =>
    '<button data-jump="'+esc(key)+'">'+esc(node(key).title)+'</button>').join('')+'</div></div>'
  show(n.title,`
    <div><p class="note">${esc(category(n.categoryId))} · ${cap(n.kind)} · ${engineName(n.engine)}</p>${mark(n)}</div>
    ${n.problemIds.length?'<div>'+memberships(n).map(name=>'<span class="problem-tag">'+esc(name)+'</span>').join('')+'</div>':''}
    <div class="reading">${esc(n.statement)}</div>
    ${references(n.dependencies,'Depends on')}
    ${references(state.atlas.nodes.filter(other => other.dependencies.includes(id)).map(other=>other.id),'Used by')}
    ${prose && checked ? '<div><h3>English proof</h3><small>'+(review?'Reviewed · '+esc(review.category):'Awaiting librarian review')+'</small></div><article class="reading">'+esc(prose)+'</article>':''}
    ${source ? `<details ${prose?'':'open'}><summary>${engineName(n.engine)} source</summary><pre>${esc(source)}</pre></details>
    <p class="${statusOf(id)==='failed'?'error':'note'}">${esc(result?.message || (pendingCommit ? 'GitHub Actions is checking this proof.' : 'Publish this draft in GitHub to run the checker.'))}</p>` : ''}
    ${isPublished(n) && source ? `<a href="${repoURL}/blob/main/${sourcePath(n)}" target="_blank" rel="noopener">View source on GitHub</a>` : ''}
    ${checked ? button('translate',prose?'Edit English proof':'Write in English','yellow'):''}
    ${canClaim && !reservation ? '<div class="two">'+button('take','Take task','dark')+button('claim',icon('agent')+'Invite an agent')+'</div>':''}
    ${reservation ? '<p class="notice">'+reservation+' · <a target="_blank" rel="noopener" href="'+repoURL+'/issues">Check progress on GitHub</a></p>':''}
    ${!source && n.kind!=='definition' && !ready(n)?'<p class="notice">This task opens after its prerequisites have proof files.</p>':''}`,
    button('edit',icon('edit')+'Edit node','left')+button('dependent',icon('plus')+'Add dependent')+
    (view==='map'?'':button('locate','Show on map','dark')),true)
  $('#edit').onclick = () => edit(n)
  $('#dependent').onclick = () => edit(null,n)
  if ($('#locate')) $('#locate').onclick = () => {
    location.hash = 'map'
    window.addEventListener('hashchange',() => {
      $('#query').value = n.title
      render()
      fit()
    },{once:true})
  }
  $$('#modal [data-jump]').forEach(el => el.onclick = () => detail(node(el.dataset.jump)))
  if ($('#translate')) $('#translate').onclick = () => editor(n)
  if ($('#claim')) $('#claim').onclick = () => agent(n,task)
  if ($('#take')) $('#take').onclick = () => reserve(n,task)
}

function reserve(n,task) {
  const command = 'node scripts/agent.mjs next'+(n?' '+n.id:'')+' --queue '+task+' --model human'
  show(roles[task].tab,`
    <h3>${esc(n?.title || roleNames[roleFor(task)])}</h3>
    <p>Run this command in an up-to-date <a target="_blank" rel="noopener" href="${repoURL}">ProofAtlas checkout</a> with Node.js and GitHub CLI signed in. It reserves ${n?'this task':'the next available task'} for two hours under your GitHub login. If there is no work, the command returns an empty result.</p>
    <textarea id="command" aria-label="Reservation command" class="code" rows="3" readonly>${esc(command)}</textarea>
    <p>${roles[task].action} Replace NUMBER with the reservation issue number.</p>
    <pre>node scripts/agent.mjs check NUMBER
${task==='mapreview'?'Review the diff, then have the maintainer choose one command:\nnode scripts/agent.mjs review NUMBER --decision approve\nnode scripts/agent.mjs review NUMBER --decision reject':'node scripts/agent.mjs submit NUMBER'}</pre>
    <a target="_blank" rel="noopener" href="${latest.base}/skill.md">Setup and submission guide</a>`,
    button('backDetail','Back')+button('reserve',icon('copy')+'Copy command','yellow'))
  $('#backDetail').onclick = () => {
    if (!n) modal.close()
    else if (['problem','subproblem','revision'].includes(n.kind)) problemTask(n,task)
    else detail(n)
  }
  $('#reserve').onclick = async () => {
    try {
      await navigator.clipboard.writeText(command)
      $('#reserve').textContent = 'Copied'
    } catch { $('#command').select() }
  }
}

function editor(n) {
  const source = state.sources[n.id]
  const draft = n.engine === 'lean' ? translateLean(source) : translateEndash(source)
  show('Write in English',`
    <div><h3>${esc(n.title)}</h3><p>${esc(n.statement)}</p></div>
    <pre>${esc(source)}</pre>
    <p class="note">Review each step against the verified source. The automatic draft can leave unfamiliar syntax unchanged.</p>
    <label>English argument<textarea id="prose" rows="10">${esc(state.reviews[n.id]?.english || state.english[n.id] || draft)}</textarea></label>
    <label class="check"><input id="reviewed" type="checkbox">I checked this explanation against the formal proof.</label>
    <p class="error" id="error" hidden></p>`,
    button('cancel','Cancel')+button('save','Save to library','yellow'),true)
  $('#cancel').onclick = () => detail(n)
  $('#save').onclick = () => {
    const text = $('#prose').value.trim()
    if (!text || !$('#reviewed').checked) return fail('Enter and review the English explanation first.')
    if (text !== state.english[n.id]) {
      delete state.reviews[n.id]
      delete state.draftHashes[n.id]
      state.english[n.id] = text
    }
    save()
    modal.close()
    if (view === 'library' || scoped()) clearFilters()
    else location.hash = 'library'
    toast('Publish in GitHub to share the English proof.')
  }
}

function agent(n,task=queue) {
  const join = latest.base+'/join.txt'
  show('Connect your agent',`
    <p>Paste this invitation into Codex, Claude Code, Cursor or another coding agent with terminal access.</p>
    ${n?'<p class="notice">'+esc(n.title)+'</p>':''}
    <label>Agent role<select id="role" ${n?'disabled':''}>${Object.entries(roleNames).map(([id,title])=>option(id,title,roleFor(task))).join('')}</select></label>
    <label id="laneLabel">Task<select id="lane" ${n?'disabled':''}>${['prove','english'].map(id=>option(id,roles[id].tab,task)).join('')}</select></label>
    <p class="note" id="roleAction"></p>
    <textarea id="invitation" class="code" rows="6" readonly aria-label="Agent invitation"></textarea>
    <p class="note">Your agent uses GitHub CLI to reserve one task for two hours and submits its work as a pull request. The reservation lists your GitHub login and model. Your own agent's usage limits apply.</p>
    <p><a target="_blank" rel="noopener" href="${join}">Read join.txt</a> · <a target="_blank" rel="noopener" href="${latest.base}/skill.md">Agent guide</a></p>`,
    button('copy',icon('copy')+'Copy invitation','yellow'))
  $('#role').onchange = $('#lane').onchange = () => {
    $('#copy').innerHTML = icon('copy')+'Copy invitation'
    const role = $('#role').value
    const lanes = role==='contributor'?['prove','english']:role==='librarian'?['librarian','mapreview']:[role]
    const lane = lanes.includes($('#lane').value)?$('#lane').value:lanes.includes(task)?task:lanes[0]
    $('#lane').innerHTML = lanes.map(id=>option(id,roles[id].tab,lane)).join('')
    $('#laneLabel').hidden = lanes.length===1
    $('#roleAction').textContent = roles[lane].action
    const target = n ? ' for '+(n.kind==='revision'?'pull request ':['problem','subproblem'].includes(n.kind)?n.kind+' ':'node ')+n.id : ''
    $('#invitation').value = 'Join ProofAtlas using '+join+'. Use my GitHub CLI account to reserve one task in the '+lane+' queue'+target+'. '+roles[lane].action+(lane==='mapreview'?' Do not approve, merge or close it without explicit authorization.':' Check your work and submit it for review.')+' If the task is unavailable, stop.'
  }
  $('#lane').replaceChildren()
  $('#lane').onchange()
  $('#copy').onclick = async () => {
    try {
      await navigator.clipboard.writeText($('#invitation').value)
      $('#copy').textContent = 'Copied'
    } catch {
      $('#invitation').select()
      $('#copy').textContent = 'Press Ctrl+C or copy the selection'
    }
  }
}

function github() {
  const tree = changes(original,state)
  const conflict = original.commit !== latest.commit && !pendingCommit
  const proposing = tree.some(entry=>entry.path==='atlas.json')
  const submitLabel = proposing?'Submit for review':'Publish changes'
  const canPost = tree.length && !conflict && !pendingCommit
  show('GitHub',`
    <div><a target="_blank" rel="noopener" href="${repoURL}">${esc(latest.repo)}</a> · main</div>
    <p>${tree.length ? count(tree.length,'file')+' changed locally. '+(proposing?'Submit the complete draft as a public pull request. The public layout stays unchanged until a different Librarian with write access approves and merges it.':'Publishing commits these changes to the public repository.'):'No unpublished changes on this device.'}</p>
    ${pendingCommit?'<p class="notice">Waiting for the new build. This page will refresh once the results are available.</p>':''}
    ${conflict?'<p class="notice">GitHub has a newer map. Download your draft before discarding it to load the latest version.</p>':''}
    ${proposing?'<details open><summary>Map edits</summary><ul>'+localEdits().map(change=>'<li>'+esc(change)+'</li>').join('')+'</ul></details>':''}
    ${tree.length?'<details><summary>Changed files</summary><pre>'+tree.map(entry => (entry.sha === null ? 'Delete ' : 'Update ')+esc(entry.path)).join('\n')+'</pre></details>':''}
    ${canPost ? `<label>Repository access token<input type="password" id="access" autocomplete="off" placeholder="Fine-grained GitHub token"></label>
    <p class="note">Use a <a target="_blank" rel="noreferrer" href="https://github.com/settings/personal-access-tokens/new">fine-grained token</a> limited to this repository with Contents${proposing?' and Pull requests':''} read and write access. It goes directly to GitHub for this update and is never saved.</p>`:''}
    <p class="note"><a target="_blank" rel="noopener" href="${repoURL}/actions">Verification runs</a> · <a target="_blank" rel="noopener" href="${repoURL}/pulls">Pull requests</a> · <a target="_blank" rel="noopener" href="${repoURL}/issues">Reservations</a></p>
    <p class="error" id="error" hidden></p>`,
    (tree.length?button('discard','Discard draft','danger plain left'):'')+button('download','Download JSON')+(canPost?button('publish',submitLabel,'yellow'):''))
  $('#download').onclick = () => {
    const anchor = document.createElement('a')
    anchor.href = URL.createObjectURL(new Blob([JSON.stringify(state,null,2)],{type:'application/json'}))
    anchor.download = 'proofatlas.json'
    anchor.click()
    setTimeout(() => URL.revokeObjectURL(anchor.href),1000)
  }
  if ($('#discard')) $('#discard').onclick = () => {
    if (!confirm('Discard all unpublished edits in this browser?')) return
    if (!pendingCommit) original = latest
    state = clone(original)
    editing = false
    save()
    modal.close()
    if (scoped() && !currentScope()) location.hash = 'problems'
    else clearFilters()
  }
  if ($('#publish')) $('#publish').onclick = async event => {
    const token = $('#access').value.trim()
    if (!token) return fail('Enter a repository token to publish.')
    $('#access').value = ''
    const publishing = event.currentTarget
    publishing.disabled = $('#close').disabled = $('#discard').disabled = true
    modal.oncancel = e => e.preventDefault()
    publishing.textContent = 'Publishing…'
    try {
      const response = await publish(original,tree,token)
      if (proposing) {
        reviews = [reviewTask(response),...reviews.filter(r=>r.id!==String(response.number))]
        refreshed = 0
        editing = false
        state = clone(original)
        save()
        if (scoped() && !currentScope()) {
          history.replaceState(null,'','#tasks')
          queue = 'mapreview'
          route()
        } else clearFilters()
        show('Submitted for review','<p>The public layout is visible again. Librarians can review this draft in Tasks → Librarian → Map reviews.</p><a target="_blank" rel="noopener" href="'+repoURL+'/pull/'+response.number+'">Open pull request #'+response.number+' ↗</a>')
        return
      }
      pendingCommit = response
      setPreference('awaiting',pendingCommit)
      state.commit = pendingCommit
      original = clone(state)
      save()
      modal.close()
      render()
      toast('Published. GitHub Actions will refresh the map after checking.')
      watchBuild()
    } catch (error) {
      fail(error.message)
      publishing.disabled = $('#close').disabled = $('#discard').disabled = false
      publishing.textContent = submitLabel
    } finally { modal.oncancel = null }
  }
}
async function watchBuild() {
  if (!pendingCommit) return
  try {
    const fresh = normalize(await snapshots())
    if (fresh.commit === pendingCommit) {
      if (changes(original,state).length) {
        for (const [id,source] of Object.entries(state.sources)) {
          if (source === fresh.sources[id] && fresh.results[id]) state.results[id] = fresh.results[id]
        }
      } else state = clone(fresh)
      latest = original = fresh
      pendingCommit = null
      setPreference('awaiting',null)
      save()
      render()
      toast('Verification complete. Results updated.')
      return
    }
  } catch { /* Retry during deployment. */ }
  setTimeout(watchBuild,20000)
}

function toggleFilters(open) {
  $('.filter-menu').hidden = !open
  $('#filters').setAttribute('aria-expanded',String(open))
}
$$('[data-icon]').forEach(el => el.outerHTML = icon(el.dataset.icon))
$('#engine').value = getPreference('verifier') === 'endash' ? 'endash' : 'lean'
$('#engine').onchange = () => setPreference('verifier',$('#engine').value)
$('#agent').onclick = event => {
  event.preventDefault()
  agent()
}
$('#github').onclick = $('#reviewDraft').onclick = github
$('#manage').onclick = manage
$('#newProblem').onclick = () => problemEditor()
$('#new').onclick = () => edit()
$('#filters').onclick = () => toggleFilters($('.filter-menu').hidden)
$('#clear').onclick = clearFilters
$('#query').oninput = $('#problemFilter').onchange = $('#category').onchange = $('#status').onchange = () => {
  render()
  if (view === 'map') fit()
}
document.addEventListener('click',event => {
  if (!event.target.closest('.toolbar')) toggleFilters(false)
})
document.addEventListener('keydown',event => {
  if (modal.open) return
  if (event.key === 'Escape') {
    toggleFilters(false)
    $('#workspace').classList.remove('full')
    if (editing) { editing = false; render() }
  }
  if (!scoped() && event.key === '/' && !event.target.matches('input,textarea,select')) {
    event.preventDefault()
    $('#query').focus()
  }
})
function start(data) {
  latest = normalize(data)
  original = latest
  state = clone(original)
  repoURL = 'https://github.com/'+latest.repo
  window.addEventListener('hashchange',route)
  route()
  if ($('#startup')) $('#startup').hidden = true
  restoreDraft()
}

// Published pages include the complete snapshot. Retain the JSON entry point
// for development servers and earlier cached HTML.
const initial = $('#initialData')
if (initial) start(JSON.parse(initial.textContent))
else snapshots().then(start).catch(() => {
  toast('Could not load the workspace. Reload the page to try again.')
})
