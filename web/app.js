import { settings, beginLogin, receiveLogin, redeem, pairing, authorizeComputer } from './oauth.js'
import { mountMini, localMap } from './mini.js'
import { taskQueues, mapEdits, publishedReports, filterReports } from './tasks.js'
import { renderResearch } from './research.js'
import { icon, orbit } from './art.js'
import { translateLean, translateEndash } from './english.js'
import { arrange } from './layout.js'
import { draw, fit, problemHue } from './graph.js'
import { snapshots, publish, changes, sourcePath, reservations, connectAccount, needsProposal, immediateProof } from './github.js'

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
const taskTypes = {
  computational:'Solve by calculation or a decision procedure.',
  standard:'Use established results and familiar proof techniques.',
  research:'Tackle a difficult proof that may need new ideas.'
}
function proofType(node) {
  if (!kinds.includes(node.kind) || node.kind === 'definition') return ''
  return Object.hasOwn(taskTypes,node.taskType) ? node.taskType : 'standard'
}
const taskTypeOptions = (selected,allowAll=false) => (allowAll ? option('','All types',selected) : '') +
  Object.keys(taskTypes).map(type=>option(type,cap(type),selected)).join('')
const typeBadge = type => type ? `<span class="proof-type" data-type="${type}" title="${taskTypes[type]}">${cap(type)}</span>` : ''
const checkerLanes = ['checkstatement','checkproof']
const typedLane = lane => lane==='prove' || checkerLanes.includes(lane)
const selectedType = () => view === 'tasks' && typedLane(queue) ? $('#taskTypeFilter').value : ''
const approved = decision => decision?.decision==='approve'
const formalStatus = id => state.sources[id] ? state.results[id]?.status || 'pending' : 'open'
function statusOf(id) {
  const check = state.checks[id]
  if (check?.statement?.decision==='revise' || check?.proof?.decision==='revise') return 'failed'
  const formal = formalStatus(id)
  if (formal!=='verified') return formal
  return approved(check?.statement) && approved(check?.proof) ? 'verified' : 'pending'
}
const cannotCheck = n => !!account && state.checks[n.id]?.blocked?.includes(account.id)
function checkLane(n) {
  const r = state.checks[n.id]
  if (n.kind==='definition') return
  if (!r?.statement) return 'checkstatement'
  if (approved(r.statement) && r.proofTarget && !r.proof && formalStatus(n.id)==='verified') return 'checkproof'
}
const draftKey = 'proofatlas-v1'
let toastTimer
let view
let queue = 'prove'
let active = new Map()
let refreshed = 0
let refreshing
let scopeId
let unmount
const scoped = () => view === 'problem' || view === 'subproblem' || view === 'report'
const reports = () => publishedReports(latest.atlas,latest.assignments)
const localEdits = () => mapEdits(original.atlas,state.atlas)
function queues() {
  const drafts = books().filter(n => !state.reviews[n.id])
  const tasks = taskQueues(state.atlas,statusOf,ready,needsEnglish,drafts,latest.assignments)
  for (const lane of checkerLanes) tasks[lane] = state.atlas.nodes.filter(n=>checkLane(n)===lane && !cannotCheck(n))
  return tasks
}
const roleNames = {contributor:'Contributor',checker:'Checker',librarian:'Librarian',creator:'Creator',mapmaker:'Map Maker'}
const roleLanes = {contributor:['prove','search','calculate','english'],checker:checkerLanes,creator:['creator','design']}
const roleFor = lane => Object.keys(roleLanes).find(role=>roleLanes[role].includes(lane)) || lane
const proposalLane = lane => roleLanes.creator.includes(lane)
const mapLane = lane => proposalLane(lane) || lane==='mapmaker'
const inviteLabel = lane => proposalLane(lane) ? 'Reserve with agent' : 'Invite '+roleNames[roleFor(lane)]
const briefLane = lane => ['search','calculate'].includes(lane)
const roles = {
  checkstatement:{title:'Checker',tab:'Check statements',action:'Check the hypotheses, quantifiers and conclusion. Approve a precise statement or request a revision with a corrected formulation.'},
  checkproof:{title:'Checker',tab:'Check proofs',action:'Compare the formally verified proof with the approved statement and check every assumption. Approve it for Map Maker or request specific corrections.'},
  mapmaker: {title:'Map Maker',tab:'Organize map',action:'Organize proof circles, subproblems and information. Connect accepted proofs and preserve existing work. Submit only atlas.json.'},
  design: {title:'Creator',tab:'Create tasks',action:'Create one task for a Contributor. For Prove, add one lemma or subproof to atlas.json. For Search or Calculate, fill the assignment template returned by next. Submit only one file.'},
  prove: {title:'Prover',tab:'Prove',action:'Prove the assigned statement in Lean 4 or Endash.'},
  search: {title:'Researcher',tab:'Search',action:'Find useful references, prior results or data for this problem. Submit a Markdown answer explaining their relevance with links to the sources.'},
  calculate: {title:'Calculator',tab:'Calculate',action:'Run the requested long calculation. Save checkpoints outside the repository. If the two-hour reservation expires, reserve the same task again if available before continuing. Submit a reproducible Markdown report with ## Method and ## Result.'},
  english: {title:'Writer',tab:'Write in English',action:'Write a faithful English proof from the verified source.'},
  librarian: {title:'Librarian',tab:'Review English',action:'Compare the draft to the verified formal source, correct it and assign a library category. Submit a review file.'},
  creator: {title:'Creator',tab:'Explore paths',action:'Propose one new proof path for the assigned problem or subproblem. Append supporting lemmas or subproofs to atlas.json and set taskType to computational, standard or research for each new node. Preserve existing nodes and submit only atlas.json.'}
}
function normalize(data) {
  data.atlas.problems ??= []
  data.atlas.subproblems ??= []
  for (const n of data.atlas.nodes) {
    n.problemIds ??= []
    n.subproblemIds ??= []
  }
  data.checks ??= {}
  data.reviews ??= {}
  data.assignments ??= []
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
let pendingCommit = null
let db
let edited = false

let account = null
let credential = ''
const accountKey = () => latest.repo+'/'+account.id
function accountLabel() {
  const button = $('#account')
  button.title = account?'@'+account.login+' · '+(account.admin?'Admin':'Member'):'Connect GitHub'
  button.setAttribute('aria-label',button.title)
  button.innerHTML = icon('github')+'<span>'+esc(account?(account.admin?'Admin':'@'+account.login):'Sign in')+'</span>'
}

function profile() {
  if (!account) return signIn()
  const records = Object.values(latest.checks)
  const id = account.id
  show('@'+account.login,`
    <p><strong>${account.admin?'Admin':'Member'}</strong> · GitHub ID ${id}</p>
    <p>${account.admin?'Your own completed proofs skip the Checker queue. Lean 4 or Endash still verifies each source.':'Take a task or connect your agent using the same GitHub account.'}</p>
    <p class="note">${records.filter(r=>r.proposerId===id).length} proposals · ${records.filter(r=>r.solver?.id===id).length} proofs · ${records.filter(r=>[r.statement,r.proof].some(v=>v?.id===id && !v.admin)).length} nodes reviewed</p>
    <p class="note">Drafts are saved separately on this device. Your session ends when you sign out or reload this page.</p>
    <a target="_blank" rel="noopener" href="https://github.com/${encodeURIComponent(account.login)}">View GitHub profile ↗</a>`,
    button('signOut','Sign out','plain left')+button('openGitHub','Repository','dark'))
  $('#openGitHub').onclick = github
  $('#signOut').onclick = () => signOut('Signed out.')
}

let signingIn = false
let expiryTimer
function signOut(message) {
  clearTimeout(expiryTimer)
  db?.close()
  db = account = pendingCommit = null
  credential = ''
  edited = false
  original = latest
  state = clone(latest)
  $('#draftBar').hidden = $('#github b').hidden = $('#storageNote').hidden = true
  accountLabel()
  route()
  toast(message)
}

async function signIn(switchAccount = false) {
  if (account) return profile()
  if (signingIn) return
  const config = settings(latest)
  if (!config) return toast('GitHub sign-in is awaiting configuration by the repository owner.')
  if (location.origin+location.pathname!==config.callback) {
    const target = new URL(config.callback)
    target.hash = location.hash
    return location.assign(target)
  }
  signingIn = true
  try {
    const destination = new URL(await beginLogin(config,location.hash,queue))
    if (switchAccount===true) destination.searchParams.set('prompt','select_account')
    location.assign(destination.href)
  } catch {
    signingIn = false
    toast('Could not start GitHub sign-in. Allow session storage and try again.')
  }
}

async function finishSignIn(attempt) {
  signingIn = true
  $('#account').disabled = true
  $('#account').innerHTML = icon('github')+'<span>Signing in…</span>'
  try {
    if (attempt.error) return toast(attempt.error)
    const {token,expiresIn} = await redeem(settings(latest),attempt)
    const confirmed = await connectAccount(latest.repo,token)
    account = confirmed
    credential = token
    const seconds = Math.min(8*3600,expiresIn>0 ? expiresIn : 8*3600)
    expiryTimer = setTimeout(()=>signOut('Your GitHub session expired. Sign in again.'),seconds*1000)
    pendingCommit = getPreference('awaiting/'+accountKey())
    await restoreDraft()
    if (account!==confirmed) return
    render()
    toast('Signed in as @'+confirmed.login+' · '+(confirmed.admin?'Admin':'Member'))
  } catch {
    toast('GitHub sign-in failed. Try again or check the app installation.')
  } finally {
    signingIn = false
    $('#account').disabled = false
    accountLabel()
    if (location.hash.startsWith('#pair/')) showPairing()
  }
}

function showPairing() {
  const request = pairing(location.hash,roles)
  const cancel = () => {
    history.replaceState(null,'',location.pathname+'#map')
    route()
  }
  if (!request) {
    cancel()
    return toast('Invalid pairing link. Start a new connection from your computer.')
  }
  const {login,userId,model,queue:lane,type,id} = request
  const mismatch = account && (account.id!==userId || account.login!==login)
  const target = id && (node(id)?.title || child(id)?.name || problem(id)?.name || latest.assignments.find(item=>item.id===id)?.title || id)
  show('Connect computer',`
    <p>Authorize <strong>${esc(model)}</strong> on this computer to work as <strong>@${esc(login)}</strong> on ${esc(latest.repo)}.</p>
    <div class="notice"><strong>${esc(roleNames[roleFor(lane)])} · ${esc(roles[lane].tab)}</strong>${type?' · '+esc(cap(type)):''}<br>${target?esc(target):'Next available task'}</div>
    <p>One task · Up to two hours. Your agent can reserve ${proposalLane(lane)?'one new proposal':'a task'} and submit its work using your local GitHub CLI account.</p>
    <p class="note">Only continue if you started this connection on this computer. The link opens a local confirmation page. Ending the session leaves your GitHub CLI signed in.</p>
    <p class="error" id="error" ${mismatch?'':'hidden'}>${mismatch?'Signed in as @'+esc(account.login)+'. Use the same GitHub account as your computer.':''}</p>`,
    button('cancelPair','Cancel','plain left')+button('authorizePair',icon('github')+(mismatch?'Switch account':account?'Approve computer':'Sign in with GitHub'),'dark'))
  $('#cancelPair').onclick = $('#close').onclick = cancel
  modal.oncancel = () => { modal.oncancel = null; cancel() }
  modal.addEventListener('close',()=>{ modal.oncancel = null },{once:true})
  $('#authorizePair').onclick = async event => {
    if (mismatch) { signOut('Choose the same GitHub account as your computer.'); return signIn(true) }
    if (!account) return signIn()
    const control = event.currentTarget
    const identity = account
    control.disabled = true
    try {
      const url = await authorizeComputer(settings(latest),credential,request)
      if (account===identity && control.isConnected && modal.open) location.replace(url)
    } catch {
      if (control.isConnected) fail('Could not authorize this computer. Start a new connection and check your GitHub account.')
    } finally { control.disabled = false }
  }
}

function openDrafts() {
  const key = accountKey()
  return new Promise((resolve,reject) => {
    const request = indexedDB.open(draftKey,1)
    request.onupgradeneeded = () => request.result.createObjectStore('local')
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new Error('Draft storage blocked'))
    request.onsuccess = () => {
      const connection = request.result
      try {
        const read = connection.transaction('local').objectStore('local').get(key)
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
    if (dirty || pendingCommit) store.put({state,original,pendingCommit},accountKey())
    else store.delete(accountKey())
    tx.onabort = storageWarning
  } catch { storageWarning() }
}

function storageWarning() {
  db = null
  if ($('#storageNote')) $('#storageNote').hidden = false
}

async function restoreDraft() {
  const identity = account
  let timer
  try {
    const timeout = new Promise((_,reject) => {
      timer = setTimeout(()=>reject(new Error('Draft storage timed out')),2400)
    })
    const {connection,saved} = await Promise.race([openDrafts(),timeout])
    if (identity!==account) { connection.close(); return }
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
      setPreference('awaiting/'+accountKey(),null)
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
const isPublished = n => briefLane(n.kind) ? latest.assignments.some(a=>a.id===n.id && !a.answer)
  : ['problem','subproblem'].includes(n.kind)
  ? original.atlas[n.kind+'s'].some(p => p.id === n.id && p.name === n.title) && !pendingCommit
  : original.atlas.nodes.some(old => old.id === n.id && old.title===n.title && old.statement === n.statement && old.engine === n.engine && old.kind === n.kind && proofType(old) === proofType(n) && old.dependencies.join() === n.dependencies.join()) && original.sources[n.id] === state.sources[n.id] && original.english[n.id] === state.english[n.id] && !pendingCommit
function ready(n) {
  const check = state.checks[n.id]
  const ownProposal = account?.admin && check?.proposerId===account.id && !check.statement
  return n.kind!=='definition' && (approved(check?.statement) || ownProposal) &&
    (!state.sources[n.id] || formalStatus(n.id)==='failed' || check?.proof?.decision==='revise') &&
    n.dependencies.every(id=>node(id)?.kind==='definition' || state.sources[id])
}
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
    n => detail(node(n.id)), null, regions, id => location.hash = circleLink(problem(id)||child(id)), null, false, state.atlas.problems)
}

function problemNodes(p) {
  return state.atlas.nodes.filter(n => n.problemIds.includes(p.id))
}

const isInfo = group => group?.type === 'information'
const circleLink = group => '#'+(group.problemId?'subproblem':'problem')+'/'+group.id
const currentScope = () => view==='report' ? reports().find(item=>item.id===scopeId) :
  view==='problem'?problem(scopeId):child(scopeId)
function scopedAgent(group,lane) {
  const task = queues()[lane].find(item=>item.id===group.id)
  if (!task || !isPublished(task)) return toast('This scope is unavailable. Refresh the map and try again.')
  if (active.has(lane+'/'+task.id)) return toast('This task is already reserved or in review.')
  agent(task,lane)
}

function scopeTasks() {
  const panel = $('#scopeTasks')
  const rows = []
  const tasks = queues()
  for (const lane of ['prove','search','calculate','english',...checkerLanes,'librarian','creator','design','mapmaker']) {
    for (const task of tasks[lane]) {
      if (!(view==='problem'?task.problemIds:task.subproblemIds).includes(scopeId)) continue
      if (active.has(lane+'/'+task.id)) continue
      rows.push({task,lane,available:isPublished(task)})
    }
  }
  panel.innerHTML = `<div class="scope-head"><h2>Available tasks</h2><small>${rows.filter(r=>r.available).length}</small></div>
    ${rows.map(({task,lane,available},i)=>`<button class="scope-row" data-task="${i}">
      <span><small>${roles[lane].tab} · ${roleNames[roleFor(lane)]}</small>${esc(task.title)} ${typeBadge(proofType(task))}</span>
      <span class="take">${available?(proposalLane(lane)?'Reserve':mapLane(lane)?'Invite agent':'Take task'):'Local draft'}</span></button>`).join('') || '<p class="scope-note">No available tasks in this section.</p>'}
    ${rows.some(r=>!r.available)?'<p class="scope-note">Draft tasks become available after the map is approved and published.</p>':''}`
  for (const el of panel.querySelectorAll('[data-task]')) {
    const {task,lane} = rows[el.dataset.task]
    el.onclick = () => openTask(task,lane)
  }
}

function renderScope() {
  const container = $('#scope')
  const group = currentScope()
  if (view==='report') return renderReport(container,group)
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
      ${button('scopeMapMaker',icon('map')+'Map Maker')}
      ${info?'':button('scopeExplore',icon('paths')+'Explore paths','dark') + button('scopeDesign',icon('agent')+'Create tasks','yellow')}
    </div></div>
    ${sub || info ? '<div class="scope-description"><h3>Description</h3><div class="reading">'+esc(description || 'No description yet.')+'</div></div>' :
      (description?'<div class="scope-description reading">'+esc(description)+'</div>':'')}
    ${info?'':`<div class="scope-grid ${sub?'subpage':''}">
      ${sub ? `<section class="pane"><div class="scope-head"><h2>Lemma library</h2><small>${library.length}</small></div>
        ${library.map(n=>`<button class="scope-row" data-member="${n.id}"><span><small>${cap(n.kind)} · ${engineName(n.engine)}${state.english[n.id]?' · English':''}</small>${esc(n.title)}</span>${mark(n)}</button>`).join('') ||
          '<p class="scope-note">Verified lemmas and theorems will appear here with their sources and English proofs.</p>'}</section>` :
        `<section class="pane map-pane">
          <div class="scope-head"><h2>Proof map</h2><span>${count(members.length,'node')} · ${verified.length} verified</span>
          </div>
          <div id="mini"></div>
        </section>`}
      <div class="scope-sidebar">
        ${reportList(filterReports(reports(),{problemId:group.id}),true)}
        ${sub?'':`<section class="pane">
          <div class="scope-head"><h2>Subproblems</h2><small>${children.length}</small></div>
          ${children.map(item=>`<a class="scope-row" href="${circleLink(item)}"><span>
            <small>${isInfo(item)?'Information · '+count(item.entries?.length||0,'entry','entries'):'Proof · '+count(childNodes(item).length,'node')}</small>
            ${esc(item.name)}</span><b>→</b></a>`).join('') ||
          '<p class="scope-note">A paired Map Maker can add proof and information circles.</p>'}
        </section>`}
        <section class="pane" id="scopeTasks"></section>
      </div>
    </div>
    ${members.length ? `<details class="scope-nodes"><summary>All proof nodes · ${members.length}</summary>
      ${members.map(n=>`<button class="scope-row" data-member="${n.id}"><span>${esc(n.title)}${n.id===parent.goalId?' · Main goal':''}</span>${mark(n)}</button>`).join('')}</details>` : ''}
    `}
    ${sub?'':'<button id="showGroup" class="plain">View on global map ↗</button>'}`
  $('#scopeMapMaker').onclick = () => scopedAgent(group,'mapmaker')
  if (!info) {
    $('#scopeExplore').onclick = () => scopedAgent(group,'creator')
    $('#scopeDesign').onclick = () => scopedAgent(group,'design')
  }
  if (!sub) $('#showGroup').onclick = () => {
    window.addEventListener('hashchange', () => {
      $('#problemFilter').value = parent.id
      render()
      fit()
    }, {once:true})
    location.hash = 'map'
  }
  if (info) return renderEntries(group)
  for (const el of container.querySelectorAll('[data-member]')) el.onclick = () => detail(node(el.dataset.member))
  scopeTasks()
  if (sub) return
  unmount = mountMini($('#mini'),{
    problem:parent,subproblems:children,nodes:members.map(n=>({...n,status:statusOf(n.id)})),
    positions:parent.positions,addSubproblem:()=>scopedAgent(parent,'mapmaker'),
    openSubproblem:id=>location.hash='subproblem/'+id,
    openNode:id=>detail(node(id))
  })
}

function renderEntries(group) {
  const entries = group.entries || []
  const pane = document.createElement('section')
  pane.className = 'pane entries'
  pane.innerHTML = `<div class="scope-head"><h2>Information</h2><small>${entries.length}</small></div>
    ${entries.map((entry,i)=>`<article>
      <div><small>${esc(cap(entry.kind))}</small><h3>${esc(entry.title)}</h3></div>
      <div class="reading">${esc(entry.text)}</div>
      ${/^https?:\/\//i.test(entry.url)?'<a rel="noopener noreferrer" target="_blank" href="'+esc(entry.url)+'">Open source ↗</a>':''}
    </article>`).join('') || '<p class="scope-note">A Map Maker can add articles, notes or datasets to this circle.</p>'}`
  $('#scope').append(pane)
}

function renderProblems() {
  const search = $('#query').value.toLowerCase().trim()
  const open = state.atlas.problems.filter(p => !p.goalId || statusOf(p.goalId) !== 'verified')
  const found = filterReports(reports(),{search})
  const visible = open.filter(p => [p.name,p.statement,node(p.goalId)?.title].join(' ').toLowerCase().includes(search)
    || found.some(r=>r.parentId===p.id))
  $('#stats').textContent = count(open.length,'open problem')
  const listing = $('#listing')
  listing.hidden = false
  listing.replaceChildren()
  for (const p of visible) {
    const members = problemNodes(p).filter(n => n.kind !== 'definition')
    const verified = members.filter(n => statusOf(n.id) === 'verified').length
    const total = found.filter(r=>r.parentId===p.id).length
    const row = document.createElement('a')
    row.className = 'open-problem'
    row.innerHTML = `<span>${esc(p.name)}<small>${esc(p.statement || node(p.goalId)?.statement)}</small></span>
      <span class="progress-label">${total?'<strong class="report-count">'+count(total,'report')+'</strong> ':''}${isInfo(p)?'Information · '+count(p.entries?.length||0,'entry','entries'):count(childrenOf(p).length,'subcircle')+' · '+verified+' of '+count(members.length,'proof')+' verified'} →</span>`
    row.href = '#problem/'+p.id
    listing.append(row)
  }
  const empty = $('#empty')
  empty.hidden = visible.length > 0
  if (visible.length) return
  const heading = search ? 'No matches' : 'No open problems yet'
  const description = search ? 'Try another problem name or statement.' : 'Open problems published by a Map Maker will appear here.'
  const action = search ? button('reset','Clear search') : ''
  empty.innerHTML = '<div class="empty-icon">'+icon('problems')+'</div><h2>'+heading+'</h2><p>'+description+'</p>'+action
  if (search) $('#reset').onclick = clearFilters
}

function render() {
  unmount?.()
  unmount = null
  $('#mapReport').hidden = true
  if (scoped()) return renderScope()
  $('#taskTypeLabel').hidden = view !== 'tasks' || !typedLane(queue)
  if (view === 'problems') return renderProblems()
  const {nodes,problems} = state.atlas
  const filter = $('#category').value
  const problemFilter = $('#problemFilter').value
  const taskType = selectedType()
  const status = $('#status').value
  const search = $('#query').value.toLowerCase().trim()
  const tasks = queues()
  const {prove:open,english,librarian:drafts} = tasks
  const creating = view==='tasks' && mapLane(queue)
  const assignment = view==='tasks' && briefLane(queue)
  const published = reports()
  const matches = filter || status ? [] : filterReports(published,{problemId:problemFilter,search,lane:assignment?queue:''})
  const showReports = matches.length && (view==='library' || view==='repository' || assignment)
  const candidates = view === 'library' ? books() : view === 'tasks' ? tasks[queue] : nodes
  const heading = n => creating ? (n.kind==='problem'?'Problems':'Subproblems') :
    assignment ? (child(n.scopeId)?.name || problem(n.scopeId)?.name || 'Assignments') : view === 'library' && state.reviews[n.id]
    ? state.reviews[n.id].category : category(n.categoryId)
  const headings = [...new Set(candidates.map(heading))].sort((a,b) => a.localeCompare(b))
  $('#category').innerHTML = option('','All categories') + headings.map(name => option(name,name,filter)).join('')
  $('#problemFilter').innerHTML = option('','All problems')+problems.map(p=>option(p.id,p.name,problemFilter)).join('')
  $('#category').parentElement.hidden = $('#status').parentElement.hidden = creating || assignment
  $('#problemFilter').parentElement.hidden = false
  const list = candidates.filter(n =>
    (!filter || heading(n) === filter) && (!status || statusOf(n.id) === status)
    && (!problemFilter || n.problemIds.includes(problemFilter))
    && (!taskType || proofType(n) === taskType)
    && [n.title,n.kind,n.statement,proofType(n),heading(n),...memberships(n),state.english[n.id],state.reviews[n.id]?.english].join(' ').toLowerCase().includes(search))
  const totals = new Map()
  for (const r of matches) totals.set(r.parentId,(totals.get(r.parentId)||0)+1)
  const regions = problems.map((p,i) => ({...p,hue:problemHue(i),reports:totals.get(p.id)||0})).filter(p =>
    (!problemFilter || p.id === problemFilter) && ((!search && !filter && !status)
    || p.reports || list.some(n => n.problemIds.includes(p.id)) || (search && p.name.toLowerCase().includes(search))))
  const reportLink = $('#mapReport')
  reportLink.hidden = view!=='map' || !matches.length
  if (!reportLink.hidden) {
    const single = matches.length===1 && matches[0]
    reportLink.href = single ? '#report/'+single.id : '#library'
    reportLink.title = single ? single.title : 'Read published reports'
    reportLink.innerHTML = icon('book')+'<span>'+ (single ? 'Read report · '+esc(single.scope) : count(matches.length,'published report')) +'</span> →'
  }
  const checked = nodes.filter(n => statusOf(n.id) === 'verified').length
  const stats = {
    map:[count(nodes.length,'node'),count(problems.length,'problem'),checked+' verified'],
    repository:[count(nodes.length,'entry','entries'),count(levels().length,'category','categories')],
    library:[count(books().length,'English proof'),drafts.length+' awaiting review'],
    tasks:[open.length+' to prove',tasks.search.length+' to research',tasks.calculate.length+' to calculate',english.length+' to write in English', (drafts.length+tasks.checkstatement.length+tasks.checkproof.length)+' to review']
  }
  if (published.length) {
    const total = count(published.length,'published report')
    stats[view].push(view==='library'?total:'<a href="#library">'+total+'</a>')
  }
  $('#stats').innerHTML = stats[view].map(s => '<span>'+s+'</span>').join('')
  const filterCount = [filter,status,problemFilter,taskType].filter(Boolean).length
  $('#filters span').textContent = 'Filters' + (filterCount ? ' · '+filterCount : '')
  const listing = $('#listing')
  const empty = $('#empty')
  listing.hidden = view === 'map'
  empty.hidden = !!list.length || !!showReports || (view === 'map' && !!regions.length)
  if (view === 'map') {
    drawMap(list,regions)
  } else {
    listing.innerHTML = ''
    if (view === 'tasks') {
      const selectedRole = roleFor(queue)
      const tabs = Object.entries(roleNames).map(([id,title]) => {
        const size = (roleLanes[id] || [id]).reduce((total,lane)=>total+tasks[lane].length,0)
        return button(id,title+' · '+size,selectedRole===id?'active':'')
      }).join('')
      listing.innerHTML = '<div class="tabs">'+tabs+'</div>'
      if (roleLanes[selectedRole]) {
        const lanes = roleLanes[selectedRole]
        listing.insertAdjacentHTML('beforeend','<div class="tabs sub">'+
          lanes.map(id=>{
            const completed = briefLane(id) && published.filter(r=>r.queue===id).length
            const label = roles[id].tab+' · '+tasks[id].length+(completed?' open · '+count(completed,'report'):'')
            return button(id==='creator'?'paths':id,label,id===queue?'active':'')
          }).join('')+'</div>')
      }
      for (const el of listing.querySelectorAll('button')) {
        el.onclick = () => { queue = el.id==='paths'?'creator':roleLanes[el.id]?.[0] || el.id; clearFilters() }
      }
      if (selectedRole==='checker') {
        const excluded = nodes.filter(n=>checkLane(n)===queue && cannotCheck(n)).length
        const intro = queue==='checkstatement'?'1 · Check each proposed statement before it opens for proof.':'2 · Review the verified source before releasing it to Map Maker.'
        listing.insertAdjacentHTML('beforeend','<p class="check-help">'+intro+' Proposers and solvers cannot approve their own work.'+(excluded?' Hidden for this account · '+excluded:'')+'</p>')
      }
      if (assignment || creating || queue==='librarian') {
        const description = {
          search:'Find useful sources and explain how they help with the problem.',
          calculate:'Run a time-consuming calculation and document the method and result.',
          creator:'Reserve a new proof path for a problem or subproblem. Other Creators can explore it at the same time.',
          design:'Choose a problem or subproblem to reserve a new proposal. Other Creators can work on the same problem at the same time.',
          mapmaker:'Organize the map, add circles and connect verified results.',
          librarian:'Check English translations against verified proofs and assign library categories.'
        }
        listing.insertAdjacentHTML('beforeend','<p class="check-help">'+description[queue]+(creating?' This queue requires a paired AI agent.':'')+'</p>')
      }
      const actions = document.createElement('div')
      actions.className = 'task-actions'
      actions.innerHTML = creating ? button('inviteRole',icon('agent')+inviteLabel(queue),'dark')
        : button('nextTask','Take next task','dark') + button('inviteRole',icon('agent')+'Invite agent')
      listing.firstElementChild.append(actions)
      if ($('#nextTask')) $('#nextTask').onclick = () => reserve(null,queue)
      if (assignment && !tasks[queue].length && showReports) {
        $('#nextTask').remove()
        actions.insertAdjacentHTML('afterbegin',button('designMore',icon('agent')+'Create tasks','dark'))
        $('#designMore').onclick = () => { queue='design'; clearFilters() }
      }
      $('#inviteRole').onclick = () => {
        if (proposalLane(queue) && problemFilter) return scopedAgent(problem(problemFilter),queue)
        agent(null,queue)
      }
    }
    if (showReports && !assignment) listing.insertAdjacentHTML('beforeend',reportList(matches))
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
        const taskStatus = isPublished(n) ? active.get(queue+'/'+n.id) || (proposalLane(queue)?'Reserve →':'Available') : 'Local draft'
        const deps = n.dependencies.map(id => node(id)?.title).join(', ')
        const label = view === 'library' ? (state.reviews[n.id] ? 'Reviewed' : 'Awaiting review') : taskStatus
        const tags = !creating ? memberships(n).map(name=>'<span class="problem-tag">'+esc(name)+'</span>').join('') : ''
        const proofLabel = view === 'tasks' ? typeBadge(proofType(n)) : ''
        row.innerHTML = `<span>${esc(n.title)}<small>${esc(n.statement)}${deps && view === 'repository' ? '<br>Uses ' + esc(deps):''}</small>${proofLabel}${tags}</span><small class="type">${cap(n.kind)}</small><small class="language">${creating || assignment?'':engineName(n.engine)}</small>${view !== 'repository' ? '<small>'+label+'</small>' : mark(n)}`
        row.onclick = () => view==='tasks'?openTask(n,queue):detail(n)
        section.append(row)
      }
      listing.append(section)
    }
    if (showReports && assignment) listing.insertAdjacentHTML('beforeend',reportList(matches))
  }
  if (!empty.hidden) {
    const sections = {
      map:['Proof map','Only paired AI agents can add circles, place proof nodes and change connections.'],
      repository:['Your repository is empty','Nodes on the map appear here, grouped by category.'],
      library:['No English proofs yet','Verified proofs appear here once an editor has written the argument in English.'],
      tasks:queue==='checkstatement'?['No statements to check','New proposals by other contributors appear here after merging.']:
        queue==='checkproof'?['No proofs to check','Lean 4 or Endash must verify the source before this review opens.']:
        queue==='search' ? ['No searches available','A Creator can assign a question or topic to research.'] :
        queue==='calculate' ? ['No calculations available','A Creator can assign a long computation with explicit inputs and a target result.'] :
        queue==='mapmaker' ? ['No circles available','Map Maker tasks are grouped by problem or subproblem.'] :
        proposalLane(queue) ? ['No problems to explore','Creator tasks open for proof problems and subproblems.'] :
        queue==='librarian' ? ['No drafts awaiting review','A Librarian checks each English draft against its verified source and assigns a category.'] :
        queue==='prove' ? ['No tasks to prove','A task opens after statement approval when its prerequisites are ready.'] :
        ['No proofs awaiting an editor','Verified Lean 4 and Endash proofs open a separate English writing task.']
    }
    const filtered = search || filter || status || problemFilter || taskType
    const [title,sub] = filtered ? ['No matches','Try another search or clear the filters.'] : sections[view]
    const art = !filtered && view === 'map' ? orbit() : '<div class="empty-icon">'+icon(filtered?'search':view === 'library'?'book':view==='tasks'?'tasks':'repo')+'</div>'
    const offerDesign = view==='tasks' && ['prove','search','calculate'].includes(queue) && tasks.design.length
    const action = filtered ? button('reset','Clear search') : offerDesign ? button('createBrief',icon('agent')+'Create tasks') :
      ['map','repository'].includes(view) ? button('first',icon('agent')+'Invite Creator') : button('back','View proof map')
    empty.innerHTML = art+'<h2>'+title+'</h2><p>'+sub+'</p>'+action
    if ($('#first')) $('#first').onclick = () => agent(null,'creator')
    if ($('#createBrief')) $('#createBrief').onclick = () => { queue='design'; clearFilters() }
    if ($('#reset')) $('#reset').onclick = clearFilters
    if ($('#back')) $('#back').onclick = () => location.hash = 'map'
  }
}

function clearFilters() {
  $('#taskTypeFilter').value = ''
  $('#problemFilter').value = $('#category').value = $('#query').value = $('#status').value = ''
  toggleFilters(false)
  render()
  if (view === 'map') fit()
}
function route() {
  const [page,id] = location.hash.slice(1).split('/')
  view = Object.hasOwn(titles,page) || ['problem','subproblem','report'].includes(page) ? page : 'map'
  scopeId = id
  document.title = (titles[view] || 'Problems') + ' · ProofAtlas'
  $('.titlebar h1').textContent = titles[view] || ''
  $('#workspace').hidden = $('.titlebar').hidden = scoped()
  $('#scope').hidden = !scoped()
  $('#scope').replaceChildren()
  window.scrollTo(0,0)
  $('#workspace').className = view
  $('#query').placeholder = 'Search '+({map:'map and reports',problems:'problems',tasks:'tasks',library:'proofs and reports',repository:'entries'})[view]+'…'
  $('#query').setAttribute('aria-label',$('#query').placeholder)
  $('.controls').hidden = ['tasks','library'].includes(view)
  $('#new').hidden = $('.picker').hidden = $('#filters').hidden = view === 'problems'
  $$('nav a').forEach(link => {
    const selected = link.dataset.view === (view==='report'?'library':scoped()?'problems':view)
    link.classList.toggle('active',selected)
    if (selected) link.setAttribute('aria-current','page')
    else link.removeAttribute('aria-current')
  })
  modal.close()
  clearFilters()
  if (['tasks','problem','subproblem'].includes(view)) refreshTasks()
  if (page==='pair' && !signingIn) showPairing()
}

function refreshTasks() {
  if (refreshing || Date.now()-refreshed<30000) return
  refreshing = reservations(latest.repo).then(result=>{
    active = result.active
    refreshed = Date.now()
  }).catch(()=>{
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

function openTask(task,lane) {
  if (mapLane(lane)) return problemTask(task,lane)
  if (briefLane(lane)) return assignmentDetail(task)
  detail(node(task.id),lane)
}

function problemTask(n,lane) {
  const members = n.kind==='subproblem' ? childNodes(n) : problemNodes(n)
  const reserved = active.get(lane+'/'+n.id)
  const available = isPublished(n) && !reserved
  show(n.title,`
    <p><strong>${roles[lane].tab}</strong> · Paired AI agent</p>
    <p>${esc(roles[lane].action)}</p>
    <p class="note">${count(members.length,'existing node')} · <a href="#${n.kind}/${n.id}">Open ${n.kind}</a></p>
    ${members.length ? '<ul>'+members.map(item=>'<li>'+esc(item.title)+'</li>').join('')+'</ul>' : ''}
    ${available ? '' : '<p class="notice">'+esc(reserved || 'Only published problems are available.')+'</p>'}`,
    available?button('claim',icon('agent')+inviteLabel(lane),'dark'):'')
  if (available) $('#claim').onclick = () => agent(n,lane)
}

const reportType = r => r.queue==='search' ? 'Research note' : 'Calculation'

function reportList(items,sidebar=false) {
  if (!items.length) return ''
  const rows = items.map(r=>`<a class="report-row" href="#report/${r.id}" data-answer="${r.id}">
    <span><small>${reportType(r)} · ${esc(r.scope)}</small>${esc(r.title)}</span>
    <b aria-hidden="true">→</b></a>`).join('')
  return `<section class="reports ${sidebar?'pane':'group'}"><h3>${icon('book')}Published reports <small>${items.length}</small></h3>${rows}</section>`
}

function renderReport(container,report) {
  const library = '<a href="#library">Library</a>'
  if (!report) {
    container.innerHTML = '<div class="crumb">'+library+'</div><h2>Report unavailable</h2><p>Check the link or browse published reports in the Library.</p>'
    return
  }
  const group = [...latest.atlas.problems,...latest.atlas.subproblems].find(g=>g.id===report.scopeId)
  const heading = report.answer.match(/^#\s+([^\r\n]+)\r?\n/)
  const title = heading?.[1] || report.title
  document.title = title+' · ProofAtlas'
  container.innerHTML = `<div class="report-page">
    <div class="crumb">${library} / <a href="${circleLink(group)}">${esc(report.scope)}</a></div>
    <div class="report-meta"><span>${icon('book')}${reportType(report)}</span>
      <a target="_blank" rel="noopener noreferrer" href="${repoURL}/blob/main/answers/${report.id}.md">${icon('github')} View on GitHub ↗</a></div>
    <h1>${esc(title)}</h1>
    <details class="report-question"><summary>Original task</summary>
      <strong>${esc(report.title)}</strong><p>${esc(report.statement)}</p></details>
    <article class="research">${renderResearch(report.answer.slice(heading?.[0].length || 0))}</article>
    <a class="report-back" href="#library">← Back to Library</a>
  </div>`
}

function assignmentDetail(task) {
  if (task.answer) { location.hash = 'report/'+task.id; return }
  const lane = task.queue
  const group = problem(task.scopeId) || child(task.scopeId)
  const reserved = active.get(lane+'/'+task.id)
  const available = !reserved && isPublished(task)
  show(task.title,`
    <p><strong>${roles[lane].tab}</strong> · <a href="${circleLink(group)}">${esc(group.name)}</a></p>
    <div class="reading">${esc(task.statement)}</div>
    <p class="note">${esc(roles[lane].action)}</p>
    ${reserved ? '<p class="notice">'+esc(reserved)+'</p>':''}`,
    available ? button('take','Take task','dark')+button('claim',icon('agent')+'Invite an agent'):'')
  if (available) {
    $('#take').onclick = () => reserve(task,lane)
    $('#claim').onclick = () => agent(task,lane)
  }
}

function editProof(n) {
  if (!account) return signIn()
  if (n.kind==='definition') return
  const source = state.sources[n.id] || ''
  show('Edit proof',`
    <h3>${esc(n.title)}</h3>
    <div class="reading">${esc(n.statement)}</div>
    <label>${engineName(n.engine)} source<textarea id="code" class="code" rows="12" spellcheck="false">${esc(source)}</textarea></label>
    <p class="note">Changing the proof clears its verification and English draft. The statement and map stay unchanged.</p>
    <p class="error" id="error" hidden></p>`,
    button('cancel','Cancel')+button('save','Save draft','yellow'),true)
  $('#cancel').onclick = () => detail(n)
  $('#save').onclick = () => {
    const next = $('#code').value
    if (!next.trim()) return fail('Enter a formal proof.')
    if (source===next) return detail(n)
    if (source && !confirm('Replace the proof and clear its verification and English explanation?')) return
    state.sources[n.id] = next
    const check = state.checks[n.id]
    if (check) {
      delete check.proof
      delete check.proofTarget
      if (check.statement?.admin) delete check.statement
    }
    for (const group of [state.results,state.english,state.reviews,state.draftHashes]) delete group[n.id]
    save()
    modal.close()
    render()
    toast('Proof saved in this browser. Open GitHub to submit it for verification.')
  }
}

function fail(message) {
  $('#error').hidden = false
  $('#error').textContent = message
  $('#error').scrollIntoView({block:'nearest'})
}
function reviewProgress(n) {
  if (n.kind==='definition') return ''
  const record = state.checks[n.id]
  function step(label,value,waiting) {
    const status = value?.admin?'Admin exemption':approved(value)?'Approved':value?'Revision requested':waiting
    return '<div><strong>'+label+'</strong> · '+status+(value?' by @'+esc(value.login):'')+
      (value && !value.admin?'<p>'+esc(value.note)+'</p>':'')+'</div>'
  }
  return '<section class="review-progress">'+step('1. Statement',record?.statement,record?.statementTarget?'Awaiting Checker':'Awaiting publication')+
    step('2. Proof',record?.proof,record?.proofTarget?'Awaiting Checker':!approved(record?.statement)?'Awaiting statement approval':'Awaiting verified proof')+
    (cannotCheck(n)?'<p>You contributed to this task. A different account must review it.</p>':'')+'</section>'
}

function detail(n,selected) {
  const {id} = n
  const source = state.sources[id]
  const review = state.reviews[id]
  const prose = review?.english || state.english[id]
  const checked = statusOf(id) === 'verified'
  const result = state.results[id]
  const checking = cannotCheck(n)?null:checkLane(n)
  const task = selected===checking && checking ? checking : ready(n)?'prove':checking || (needsEnglish(n)?'english':checked && prose && !review?'librarian':null)
  const canClaim = !!task && isPublished(n)
  const reservation = active.get(task+'/'+id)
  const references = (ids,heading) => !ids.length ? '' : '<div><h3>'+heading+'</h3><div class="tabs">'+ids.map(key =>
    '<button data-jump="'+esc(key)+'">'+esc(node(key).title)+'</button>').join('')+'</div></div>'
  show(n.title,`
    <div><p class="note">${esc(category(n.categoryId))} · ${cap(n.kind)} · ${engineName(n.engine)}</p>${typeBadge(proofType(n))}${mark(n)}</div>
    ${n.problemIds.length?'<div>'+memberships(n).map(name=>'<span class="problem-tag">'+esc(name)+'</span>').join('')+'</div>':''}
    <div class="reading">${esc(n.statement)}</div>
    ${reviewProgress(n)}
    ${references(n.dependencies,'Depends on')}
    ${references(state.atlas.nodes.filter(other => other.dependencies.includes(id)).map(other=>other.id),'Used by')}
    ${prose && checked ? '<div><h3>English proof</h3><small>'+(review?'Reviewed · '+esc(review.category):'Awaiting librarian review')+'</small></div><article class="reading">'+esc(prose)+'</article>':''}
    ${source ? `<details ${prose?'':'open'}><summary>${engineName(n.engine)} source</summary><pre>${esc(source)}</pre></details>
    <p class="${statusOf(id)==='failed'?'error':'note'}">${esc(result?.message || (pendingCommit ? 'GitHub Actions is checking this proof.' : 'Publish this draft in GitHub to run the checker.'))}</p>` : ''}
    ${isPublished(n) && source ? `<a href="${repoURL}/blob/main/${sourcePath(n)}" target="_blank" rel="noopener">View source on GitHub</a>` : ''}
    ${checked ? button('translate',prose?'Edit English proof':'Write in English','yellow'):''}
    ${canClaim && !reservation ? '<div class="two">'+button('take','Take task','dark')+button('claim',icon('agent')+'Invite an agent')+'</div>':''}
    ${reservation ? '<p class="notice">'+reservation+' · <a target="_blank" rel="noopener" href="'+repoURL+'/issues">Check progress on GitHub</a></p>':''}
    ${!source && n.kind!=='definition' && approved(state.checks[id]?.statement) && !ready(n)?'<p class="notice">This task opens after its prerequisites have proof files.</p>':''}`,
    (n.kind!=='definition' ? button('edit',icon('edit')+(source?'Edit proof':'Write proof'),'left'):'')+
    (view==='map'?'':button('locate','Show on map','dark')),true)
  if ($('#edit')) $('#edit').onclick = () => editProof(n)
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
  if (mapLane(task)) return agent(n,task)
  if (!account) return signIn()
  if (n && checkerLanes.includes(task) && cannotCheck(n)) return detail(n)
  const type = typedLane(task) ? (n ? proofType(n) : selectedType()) : ''
  const command = 'node scripts/agent.mjs next'+(n?' '+n.id:'')+' --queue '+task+' --model human'+(type?' --type '+type:'')
  show(roles[task].tab,`
    <h3>${esc(n?.title || roleNames[roleFor(task)])} ${typeBadge(type)}</h3>
    <p>Run this command in an up-to-date <a target="_blank" rel="noopener" href="${repoURL}">ProofAtlas checkout</a> with Node.js and GitHub CLI signed in. It reserves ${n?'this task':'the next available task'} for two hours under your GitHub login. If there is no work, the command returns an empty result.</p>
    <textarea id="command" aria-label="Reservation command" class="code" rows="3" readonly>${esc(command)}</textarea>
    <p>${roles[task].action} Replace NUMBER with the reservation issue number.</p>
    ${checkerLanes.includes(task)?'<p class="notice">Copy the returned template to the assigned file. Keep its exact target. Set decision to approve or revise, explain the reason in note and include any corrections. Submit only the decision file.</p>':''}
    <pre>node scripts/agent.mjs check NUMBER
node scripts/agent.mjs submit NUMBER</pre>
    <a target="_blank" rel="noopener" href="${latest.base}/skill.md">Setup and submission guide</a>`,
    button('backDetail','Back')+button('reserve',icon('copy')+'Copy command','yellow'))
  $('#backDetail').onclick = () => {
    if (!n) modal.close()
    else if (briefLane(task)) assignmentDetail(n)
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
  if (!account) return signIn()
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
  let paired = !!settings(latest)
  const join = latest.base+'/join.txt'
  show('Connect your agent',`
    <div class="tabs pairModes" role="group" aria-label="Connection method">
      ${button('computer','Connect computer')}${button('direct','Direct CLI')}
    </div>
    <p id="connectionNote"></p>
    ${n?'<p class="notice">'+esc(n.title)+'</p>':''}
    <div class="two"><label>Agent role<select id="role" ${n?'disabled':''}>${Object.entries(roleNames).map(([id,title])=>option(id,title,roleFor(task))).join('')}</select></label>
    <label id="laneLabel">Task<select id="lane" ${n?'disabled':''}>${roleLanes.contributor.map(id=>option(id,roles[id].tab,task)).join('')}</select></label>
    <label id="inviteTypeLabel">Task type<select id="inviteType" ${n?'disabled':''}>${taskTypeOptions(n ? proofType(n) : selectedType(),true)}</select></label>
    </div>
    <p class="note" id="roleAction"></p>
    <label>Paste into your coding agent
    <textarea id="invitation" class="code" rows="5" readonly aria-label="Agent invitation"></textarea></label>
    <p class="note">Use a trusted agent with Git, Node.js and GitHub CLI. Reservations show your GitHub login and model publicly. Your AI provider’s limits apply.</p>
    <p><a target="_blank" rel="noopener" href="${join}">Read join.txt</a> · <a target="_blank" rel="noopener" href="${latest.base}/skill.md">Agent guide</a></p>`,
    button('copy',icon('copy')+'Copy invitation','yellow'))
  $('#computer').disabled = !settings(latest)
  $('#computer').onclick = () => { paired = true; $('#lane').onchange() }
  $('#direct').onclick = () => { paired = false; $('#lane').onchange() }
  $('#role').onchange = $('#lane').onchange = $('#inviteType').onchange = () => {
    $('#copy').innerHTML = icon('copy')+'Copy invitation'
    const role = $('#role').value
    const lanes = roleLanes[role] || [role]
    const lane = lanes.includes($('#lane').value)?$('#lane').value:lanes.includes(task)?task:lanes[0]
    const restricted = mapLane(lane)
    if (restricted) paired = true
    $('#direct').disabled = restricted
    $('#copy').disabled = restricted && !settings(latest)
    for (const [mode,selected] of [['computer',paired],['direct',!paired]]) {
      $('#'+mode).classList.toggle('active',selected)
      $('#'+mode).setAttribute('aria-pressed',String(selected))
    }
    $('#lane').innerHTML = lanes.map(id=>option(id,roles[id].tab,lane)).join('')
    $('#laneLabel').hidden = lanes.length===1
    $('#inviteTypeLabel').hidden = !typedLane(lane)
    const type = typedLane(lane) ? $('#inviteType').value : ''
    const restriction = type ? ' Pass --type '+type+' to the next command.' : ''
    const instruction = roles[lane].action + (type ? ' '+taskTypes[type] : '') +
      (role==='creator'?' Use '+engineName($('#engine').value)+' for new formal statements.':'')
    $('#roleAction').textContent = instruction
    const target = n ? ' for '+n.kind+' '+n.id : ''
    const ending = 'Verify with node scripts/connect.mjs check and send the finished work for review using node scripts/connect.mjs submit. Never share the session file or its contents.'
    const args = ' --queue '+lane+' --model YOUR_MODEL_ID'+(type?' --type '+type:'')+(n?' --id '+n.id:'')
    const direct = 'Use the Direct CLI instructions in '+join+'. Use my GitHub CLI account to reserve one task in the '+lane+' queue'+target+'.'+restriction+' '+instruction+' Check your work and submit it for review. If the task is unavailable, stop.'
    $('#invitation').value = paired ? [
      'Work on one ProofAtlas task with my local GitHub CLI account. Use a clean clone of '+repoURL+'.git on this computer. Read AGENTS.md and skill.md. Never print credentials or ask me for tokens.',
      'Replace YOUR_MODEL_ID with your actual model ID. Run node scripts/connect.mjs start'+args+' in the background. Show me its private pairing link and wait for my approval. If gh needs to sign in, ask me to use gh auth login --web.',
      'After approval, run node scripts/connect.mjs next. '+(proposalLane(lane)?'This reserves one new proposal. Existing reservations and open pull requests for the same problem do not block it. ':'')+'If no task is available, disconnect and stop. Otherwise work only on the assigned task. '+instruction+' '+ending,
      'Use node scripts/connect.mjs release to give up a reservation or node scripts/connect.mjs disconnect to end the session. Never bypass the session with direct commands.'
    ].join('\n\n') : direct
    $('#connectionNote').textContent = paired
      ? (proposalLane(lane)?'Copy the invitation to your AI agent. After approval, it can reserve a new proposal even if others are already working here. ':restricted?'Only a paired AI agent can take this task. ':'')+'Open the link on this computer within 10 minutes. Sign in with the same GitHub account as your CLI and approve one task for up to two hours.'
      : 'Your agent reserves work directly with your GitHub CLI account. This route runs without browser pairing.'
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
  const mapChange = tree.some(entry=>entry.path==='atlas.json')
  const immediate = immediateProof(original,state,tree,account)
  const proposing = needsProposal(tree) && !immediate
  const submitLabel = immediate?'Publish now':proposing?'Submit for review':'Publish changes'
  const canPost = account?.write && tree.length && !conflict && !pendingCommit && !mapChange
  show('GitHub',`
    <div><a target="_blank" rel="noopener" href="${repoURL}">${esc(latest.repo)}</a> · main</div>
    <p>${tree.length ? count(tree.length,'file')+' changed locally. '+(immediate?'Publish your completed proof immediately as Admin. GitHub records and merges the submission. Formal verification still applies.':proposing?(mapChange?'Only a paired AI agent can change the map. Download this older draft before discarding it.':'Submit your source as a pull request. Formal verification and independent Checker review are required.'):'Publishing commits these changes to the public repository.'):'No unpublished changes on this device.'}</p>
    ${pendingCommit?'<p class="notice">Waiting for the new build. This page will refresh once the results are available.</p>':''}
    ${conflict?'<p class="notice">GitHub has a newer map. Download your draft before discarding it to load the latest version.</p>':''}
    ${mapChange?'<details open><summary>Map edits</summary><ul>'+localEdits().map(change=>'<li>'+esc(change)+'</li>').join('')+'</ul></details>':''}
    ${tree.length?'<details><summary>Changed files</summary><pre>'+tree.map(entry => (entry.sha === null ? 'Delete ' : 'Update ')+esc(entry.path)).join('\n')+'</pre></details>':''}
    ${account ? '<p>Connected as @'+esc(account.login)+' · '+(account.admin?'Admin':'Member')+'</p>':button('loginGitHub',icon('github')+'Connect GitHub','dark')}
    ${account && !account.write ? '<p class="note">Use the <a target="_blank" rel="noopener" href="'+latest.base+'/skill.md">GitHub CLI workflow</a> to submit from a fork. Download your draft to keep a local copy.</p>':''}
    <p class="note"><a target="_blank" rel="noopener" href="${repoURL}/actions">Verification runs</a> · <a target="_blank" rel="noopener" href="${repoURL}/pulls">Pull requests</a> · <a target="_blank" rel="noopener" href="${repoURL}/issues">Reservations</a></p>
    <p class="error" id="error" hidden></p>`,
    (tree.length?button('discard','Discard draft','danger plain left'):'')+button('download','Download JSON')+(canPost?button('publish',submitLabel,'yellow'):''))
  if ($('#loginGitHub')) $('#loginGitHub').onclick = signIn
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
    save()
    modal.close()
    if (scoped() && !currentScope()) location.hash = 'problems'
    else clearFilters()
  }
  if ($('#publish')) $('#publish').onclick = async event => {
    if (!account) return signIn()
    const publishing = event.currentTarget
    publishing.disabled = $('#close').disabled = $('#discard').disabled = true
    modal.oncancel = e => e.preventDefault()
    publishing.textContent = 'Publishing…'
    try {
      const response = await publish(original,tree,credential,immediate,account)
      if (proposing) {
        refreshed = 0
        state = clone(original)
        save()
        clearFilters()
        show('Submitted for review','<p>After merging, verified proofs enter the Checker queue.</p><a target="_blank" rel="noopener" href="'+repoURL+'/pull/'+response.number+'">Open pull request #'+response.number+' ↗</a>')
        return
      }
      pendingCommit = response
      setPreference('awaiting/'+accountKey(),pendingCommit)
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
function isPublishedContent(id,fresh) {
  const n = node(id)
  const p = fresh.atlas.nodes.find(item=>item.id===id)
  return p && n && p.title===n.title && p.statement===n.statement && p.kind===n.kind && p.engine===n.engine &&
    proofType(p)===proofType(n) && p.dependencies.join()===n.dependencies.join()
}

async function watchBuild(identity = account) {
  if (!pendingCommit || !identity || account!==identity) return
  try {
    const fresh = normalize(await snapshots())
    if (identity!==account) return
    if (fresh.commit === pendingCommit) {
      if (changes(original,state).length) {
        for (const [id,source] of Object.entries(state.sources)) {
          if (source === fresh.sources[id] && fresh.results[id]) {
            state.results[id] = fresh.results[id]
            if (isPublishedContent(id,fresh)) state.checks[id] = fresh.checks[id]
          }
        }
      } else state = clone(fresh)
      latest = original = fresh
      pendingCommit = null
      setPreference('awaiting/'+accountKey(),null)
      save()
      render()
      toast('Verification complete. Results updated.')
      return
    }
  } catch { /* Retry during deployment. */ }
  setTimeout(()=>watchBuild(identity),20000)
}

function toggleFilters(open) {
  $('.filter-menu').hidden = !open
  $('#filters').setAttribute('aria-expanded',String(open))
}

// A merged assignment can arrive while a reader has the site open. Check
// a small version file and keep any local work or open dialogs intact.
let lastCheck = 0, checkingBuild = false
const reading = () => !document.hidden && !signingIn && !modal.open && !pendingCommit &&
  !location.hash.startsWith('#pair/') && !location.search.includes('code=')

async function refreshPublished() {
  if (!latest.builtAt || !reading() || checkingBuild || Date.now()-lastCheck<15000) return
  checkingBuild = true
  lastCheck = Date.now()
  try {
    const response = await fetch('./version.json?t='+Math.floor(lastCheck/15000),{cache:'no-store'})
    if (!response.ok) return
    const version = await response.json()
    if (!(version.builtAt>latest.builtAt) || !version.commit || version.commit===latest.commit) return
    const fresh = await snapshots(version.commit)
    if (!reading() || fresh.commit!==version.commit || fresh.builtAt!==version.builtAt ||
        fresh.repo!==latest.repo || fresh.builtAt<=latest.builtAt) return
    const dirty = changes(original,state).length>0
    latest = normalize(fresh)
    if (!dirty) {
      original = latest
      state = clone(latest)
    }
    render()
    if (view==='map') fit()
    toast(dirty?'New results published. Your draft is still saved locally.':'Updated from GitHub.')
  } catch { /* The embedded snapshot remains available offline. */ }
  finally { checkingBuild = false }
}
$$('[data-icon]').forEach(el => el.outerHTML = icon(el.dataset.icon))
$('#engine').value = getPreference('verifier') === 'endash' ? 'endash' : 'lean'
$('#engine').onchange = () => setPreference('verifier',$('#engine').value)
$('#agent').onclick = event => {
  event.preventDefault()
  agent()
}
$('#account').onclick = profile
$('#github').onclick = $('#reviewDraft').onclick = github
$('#manage').onclick = () => agent(null,'mapmaker')
$('#new').onclick = () => agent(null,'creator')
$('#filters').onclick = () => toggleFilters($('.filter-menu').hidden)
$('#clear').onclick = clearFilters
$('#taskTypeFilter').innerHTML = taskTypeOptions('',true)
$('#taskTypeFilter').onchange = $('#query').oninput = $('#problemFilter').onchange = $('#category').onchange = $('#status').onchange = () => {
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
  }
  if (!scoped() && event.key === '/' && !event.target.matches('input,textarea,select')) {
    event.preventDefault()
    $('#query').focus()
  }
})
function start(data) {
  latest = normalize(data)
  const attempt = receiveLogin(settings(latest),new URL(location.href))
  if (attempt) {
    signingIn = true
    history.replaceState(null,'',location.pathname+(attempt.hash || '#map'))
    if (Object.hasOwn(roles,attempt.queue)) queue = attempt.queue
  }
  original = latest
  state = clone(original)
  repoURL = 'https://github.com/'+latest.repo
  window.addEventListener('hashchange',route)
  route()
  if ($('#startup')) $('#startup').hidden = true
  accountLabel()
  window.addEventListener('focus',refreshPublished)
  document.addEventListener('visibilitychange',refreshPublished)
  setInterval(refreshPublished,60000)
  refreshPublished()
  if (attempt) finishSignIn(attempt)
}

// Published pages include the complete snapshot. Retain the JSON entry point
// for development servers and earlier cached HTML.
const initial = $('#initialData')
if (initial) start(JSON.parse(initial.textContent))
else snapshots().then(start).catch(() => {
  toast('Could not load the workspace. Reload the page to try again.')
})
