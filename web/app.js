import { icon, orbit } from './art.js'
import { translateLean, translateEndash } from './english.js'
import { draw, fit, locationFor } from './graph.js'
import { snapshots, publish, changes, sourcePath, reservations } from './github.js'

const $ = selector => document.querySelector(selector)
const $$ = selector => [...document.querySelectorAll(selector)]
const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[ch])
const cap = text => text[0].toUpperCase()+text.slice(1)
const count = (n, singular, plural = singular+'s') => n+' '+(n === 1 ? singular : plural)
const engineName = e => e === 'endash' ? 'Endash' : 'Lean 4'
const option = (value,label,selected) => `<option value="${esc(value)}" ${value === selected ? 'selected' : ''}>${esc(label)}</option>`
const button = (id,label,style='') => `<button type="button" class="${style}" id="${id}">${label}</button>`
const modal = $('#modal')
const titles = {map:'Proof map',repository:'Repository',library:'Library',tasks:'Tasks'}
const kinds = ['theorem','lemma','subproof','proposition','definition']
const statusOf = id => state.sources[id] ? state.results[id]?.status || 'pending' : 'open'
const draftKey = 'proofatlas-v1'
let toastTimer
let view
let queue = 'prove'
let active = new Map()
let latest = await snapshots()
let original = latest
let state = structuredClone(original)
let pendingCommit = localStorage.getItem('awaiting')
const repoURL = 'https://github.com/'+latest.repo
let db

async function storage() {
  const request = indexedDB.open(draftKey,1)
  request.onupgradeneeded = () => request.result.createObjectStore('local')
  db = await new Promise((resolve,reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  const read = db.transaction('local').objectStore('local').get(latest.repo)
  return new Promise((resolve,reject) => {
    read.onsuccess = () => resolve(read.result)
    read.onerror = () => reject(read.error)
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
  const dirty = changes(original,state).length > 0
  $('#github b').hidden = !dirty
  if (db) {
    const tx = db.transaction('local','readwrite')
    const store = tx.objectStore('local')
    if (dirty || pendingCommit) store.put({state,original},latest.repo)
    else store.delete(latest.repo)
    tx.onabort = () => toast('Could not save your draft. Download it from GitHub settings.')
  } else toast('Local storage unavailable. Download your draft before leaving.')
}

try {
  const saved = await storage()
  if (saved && (!pendingCommit || latest.commit !== pendingCommit)) {
    original = saved.original
    state = saved.state
    $('#github b').hidden = !changes(original,state).length
    if (original.commit !== latest.commit && !pendingCommit) toast('GitHub has new changes. Review your draft in GitHub settings.')
  } else {
    pendingCommit = null
    localStorage.removeItem('awaiting')
    save()
  }
} catch { toast('Draft storage unavailable in this browser.') }

const category = id => state.atlas.categories.find(c => c.id === id)?.name || 'Uncategorized'
const node = id => state.atlas.nodes.find(n => n.id === id)
const isPublished = n => original.atlas.nodes.some(old => old.id === n.id && old.statement === n.statement && old.engine === n.engine && old.kind === n.kind && old.dependencies.join() === n.dependencies.join()) && original.sources[n.id] === state.sources[n.id] && !pendingCommit
const ready = n => n.kind !== 'definition' && !state.sources[n.id] && n.dependencies.every(id => node(id)?.kind === 'definition' || state.sources[id])
const needsEnglish = n => statusOf(n.id) === 'verified' && !state.english[n.id]
const books = () => state.atlas.nodes.filter(n => statusOf(n.id) === 'verified' && state.english[n.id])
const mark = n => n.kind === 'definition' ? 'Reference' : `<span class="status ${statusOf(n.id)}">${cap(statusOf(n.id))}</span>`
const levels = () => state.atlas.categories.slice().sort((a,b) => a.name.localeCompare(b.name))

function render() {
  const nodes = state.atlas.nodes
  const filter = $('#category').value
  $('#category').innerHTML = option('','All categories') + levels().map(c => option(c.id,c.name,filter)).join('')
  const status = $('#status').value
  const search = $('#query').value.toLowerCase().trim()
  const matching = n => (!filter || n.categoryId === filter) && (!status || statusOf(n.id) === status)
    && [n.title,n.kind,n.statement,category(n.categoryId),state.english[n.id]].join(' ').toLowerCase().includes(search)
  const open = nodes.filter(ready)
  const english = nodes.filter(needsEnglish)
  const taskList = queue === 'prove' ? open : english
  const candidates = view === 'library' ? books() : view === 'tasks' ? taskList : nodes
  const list = candidates.filter(matching)
  const checked = nodes.filter(n => statusOf(n.id) === 'verified').length
  const stats = {
    map:[count(nodes.length,'node'),count(levels().length,'category','categories'),checked+' verified'],
    repository:[count(nodes.length,'entry','entries'),count(levels().length,'category','categories')],
    library:[count(books().length,'English proof'),english.length+' awaiting an editor'],
    tasks:[open.length+' to prove',english.length+' to write in English']
  }
  $('#stats').innerHTML = stats[view].map(s => '<span>'+s+'</span>').join('')
  $('#filters span').textContent = 'Filters' + (filter || status ? ' · '+Number(!!filter+!!status) : '')
  const listing = $('#listing')
  const empty = $('#empty')
  listing.hidden = view === 'map'
  empty.hidden = !!list.length
  if (view === 'map') {
    draw(list.map(n => ({...n,status:statusOf(n.id)})), n => `<span class="circle" aria-hidden="true"></span><span class="caption">${esc(n.title)}<small>${esc(category(n.categoryId))}</small></span>`,
      n => detail(node(n.id)), n => { Object.assign(node(n.id),{x:n.x,y:n.y}); save() })
  } else {
    listing.innerHTML = view === 'tasks' ? `<div class="tabs">${button('prove','Prove · '+open.length,queue==='prove'?'active':'')}${button('english','Write in English · '+english.length,queue==='english'?'active':'')}</div>` : ''
    if (view === 'tasks') for (const id of ['prove','english']) $('#'+id).onclick = () => { queue = id; clearFilters() }
    const grouped = new Map()
    for (const n of list) {
      if (!grouped.has(n.categoryId)) grouped.set(n.categoryId,[])
      grouped.get(n.categoryId).push(n)
    }
    for (const c of levels()) {
      if (!grouped.has(c.id)) continue
      const group = grouped.get(c.id).sort((a,b) => a.title.localeCompare(b.title))
      const section = document.createElement('section')
      section.className = 'group'
      section.innerHTML = `<h3>${icon(view === 'library' ? 'book':'repo')} ${esc(c.name)} <small>${group.length}</small></h3>`
      for (const n of group) {
        const row = document.createElement('button')
        row.className = 'row'
        const taskStatus = isPublished(n) ? active.get(queue+'/'+n.id) || 'Available' : 'Local draft'
        const deps = n.dependencies.map(id => node(id)?.title).join(', ')
        row.innerHTML = `<span>${esc(n.title)}<small>${esc(n.statement)}${deps && view === 'repository' ? '<br>Uses ' + esc(deps):''}</small></span><small class="type">${cap(n.kind)}</small><small class="language">${engineName(n.engine)}</small>${view === 'tasks' ? '<small>'+taskStatus+'</small>' : mark(n)}`
        row.onclick = () => detail(n)
        section.append(row)
      }
      listing.append(section)
    }
  }
  if (!list.length) {
    const sections = {
      map:['Start your proof map','Add your first theorem, lemma or subproof to begin mapping connections.'],
      repository:['Your repository is empty','Nodes on the map appear here, grouped by category.'],
      library:['No English proofs yet','Verified proofs appear here once an editor has written the argument in English.'],
      tasks:queue==='prove' ? ['No tasks to prove','A task opens when a node has a statement and its prerequisites are ready.'] :
        ['No proofs awaiting an editor','Verified Lean 4 and Endash proofs open a separate English writing task.']
    }
    const filtered = search || filter || status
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
  $('#category').value = $('#query').value = $('#status').value = ''
  toggleFilters(false)
  render()
  if (view === 'map') fit()
}
function route() {
  view = Object.hasOwn(titles,location.hash.slice(1)) ? location.hash.slice(1) : 'map'
  document.title = titles[view] + ' · ProofAtlas'
  $('h1').textContent = titles[view]
  $('#workspace').className = view
  $('#query').placeholder = 'Search '+({map:'nodes',tasks:'tasks',library:'proofs',repository:'entries'})[view]+'…'
  $('#query').setAttribute('aria-label',$('#query').placeholder)
  $('.controls').hidden = ['tasks','library'].includes(view)
  $$('nav a').forEach(link => {
    const selected = link.dataset.view === view
    link.classList.toggle('active',selected)
    if (selected) link.setAttribute('aria-current','page')
    else link.removeAttribute('aria-current')
  })
  modal.close()
  clearFilters()
  if (view === 'tasks' && original.atlas.nodes.length) {
    reservations(latest.repo).then(result => {active=result; if (view==='tasks') render()})
      .catch(() => toast('Live reservations unavailable. The agent will check before claiming a task.'))
  }
}

function show(title,body,foot='',wide=false) {
  modal.className = wide ? 'wide' : ''
  modal.innerHTML = `<div class="bar"><h2 id="modal-title">${esc(title)}</h2><button class="plain" id="close" type="button" aria-label="Close">${icon('close')}</button></div><div class="body">${body}</div>${foot?'<div class="foot">'+foot+'</div>':''}`
  $('#close').onclick = () => modal.close()
  if (!modal.open) modal.showModal()
  modal.scrollTop = 0
  modal.querySelector('[autofocus]')?.focus()
}

function edit(existing,dependency) {
  const n = existing || {title:'',kind:dependency?'subproof':'theorem',statement:'',engine:$('#engine').value,
    dependencies:dependency?[dependency.id]:[],categoryId:dependency?.categoryId || $('#category').value}
  const linkable = state.atlas.nodes.filter(item => item.id !== n.id)
  const opts = levels().map(c => option(c.id,c.name,n.categoryId)).join('')
  show(existing?'Edit node':'Add node',`
    <label>Title<input id="name" required autofocus placeholder="Name this node" value="${esc(n.title)}"></label>
    <div class="two"><label>Type<select id="kind">${kinds.map(k=>option(k,cap(k),n.kind)).join('')}</select></label>
    <label>Category<select id="group">${opts}<option value="">+ New category</option></select></label></div>
    <label id="categoryName">New category name<input id="newCategory" placeholder="Category name"></label>
    <label>Statement<textarea id="statement" rows="3" placeholder="State the claim and its hypotheses.">${esc(n.statement)}</textarea></label>
    ${linkable.length ? `<details ${n.dependencies.length?'open':''}><summary>Depends on · ${n.dependencies.length}</summary><div class="deps">${linkable.map(item=>`<label class="check"><input type="checkbox" value="${esc(item.id)}" ${n.dependencies.includes(item.id)?'checked':''}>${esc(item.title)} · ${esc(category(item.categoryId))}</label>`).join('')}</div></details>`:''}
    <div id="formal"><label>Verifier<select id="proofEngine">${option('lean','Lean 4',n.engine)}${option('endash','Endash',n.engine)}</select></label>
    <p class="note" style="margin:10px 0">Leave the source blank to open a task. GitHub Actions checks a submitted proof after publication.</p>
    <label>Proof source (optional)<textarea class="code" spellcheck="false" rows="5" id="code" placeholder="Enter a named, top-level theorem.">${esc(state.sources[n.id])}</textarea></label></div>
    <p class="error" id="error" hidden></p>`,
    (existing?button('delete','Delete','plain left danger'):'')+button('cancel','Cancel')+button('save','Save node','yellow'),true)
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
    const record = existing || {id:crypto.randomUUID(),...locationFor(state.atlas.nodes)}
    Object.assign(record,{title,statement,kind,engine,categoryId,dependencies:deps})
    if (!existing) state.atlas.nodes.push(record)
    if (changed) {
      delete state.results[record.id]
      delete state.english[record.id]
    }
    if (source.trim()) state.sources[record.id] = source
    else delete state.sources[record.id]
    cleanup()
    modal.close()
    if (view !== 'map' && view !== 'repository') location.hash = 'map'
    else clearFilters()
    toast('Draft saved on this device. Publish changes in GitHub to share it.')
  }
}
function cleanup() {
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
    for (const group of [state.sources,state.results,state.english]) delete group[n.id]
    cleanup()
    modal.close()
    clearFilters()
  }
}

function detail(n) {
  const {id} = n
  const source = state.sources[id]
  const prose = state.english[id]
  const checked = statusOf(id) === 'verified'
  const result = state.results[id]
  const canClaim = (ready(n) || needsEnglish(n)) && isPublished(n)
  const task = needsEnglish(n) ? 'english' : 'prove'
  const reservation = active.get(task+'/'+id)
  const references = (ids,heading) => !ids.length ? '' : '<div><h3>'+heading+'</h3><div class="tabs">'+ids.map(key =>
    '<button data-jump="'+esc(key)+'">'+esc(node(key).title)+'</button>').join('')+'</div></div>'
  show(n.title,`
    <div><p class="note">${esc(category(n.categoryId))} · ${cap(n.kind)} · ${engineName(n.engine)}</p>${mark(n)}</div>
    <div class="reading">${esc(n.statement)}</div>
    ${references(n.dependencies,'Depends on')}
    ${references(state.atlas.nodes.filter(other => other.dependencies.includes(id)).map(other=>other.id),'Used by')}
    ${prose && checked ? '<h3>English proof</h3><article class="reading">'+esc(prose)+'</article>':''}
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
  const command = 'node scripts/agent.mjs next '+n.id+' --queue '+task+' --model human'
  show(task === 'prove' ? 'Take a proof task' : 'Take an English task',`
    <h3>${esc(n.title)}</h3>
    <p>Run this command in an up-to-date <a target="_blank" rel="noopener" href="${repoURL}">ProofAtlas checkout</a> with Node.js and GitHub CLI signed in. It opens a two-hour reservation under your GitHub login.</p>
    <textarea id="command" aria-label="Reservation command" class="code" rows="3" readonly>${esc(command)}</textarea>
    <p>Use the file path returned by the command. ${task === 'english'?'Keep the supplied first line and write the argument below it.':'Write your proof in '+engineName(n.engine)+'.'} Replace NUMBER with the reservation issue number.</p>
    <pre>node scripts/agent.mjs check NUMBER
node scripts/agent.mjs submit NUMBER</pre>
    <a target="_blank" rel="noopener" href="${latest.base}/skill.md">Setup and submission guide</a>`,
    button('backDetail','Back')+button('reserve',icon('copy')+'Copy command','yellow'))
  $('#backDetail').onclick = () => detail(n)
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
    <label>English argument<textarea id="prose" rows="10">${esc(state.english[n.id] || draft)}</textarea></label>
    <label class="check"><input id="reviewed" type="checkbox">I checked this explanation against the formal proof.</label>
    <p class="error" id="error" hidden></p>`,
    button('cancel','Cancel')+button('save','Save to library','yellow'),true)
  $('#cancel').onclick = () => detail(n)
  $('#save').onclick = () => {
    const text = $('#prose').value.trim()
    if (!text || !$('#reviewed').checked) return fail('Enter and review the English explanation first.')
    state.english[n.id] = text
    save()
    modal.close()
    if (view === 'library') clearFilters()
    else location.hash = 'library'
    toast('Saved locally. Publish in GitHub to share the English proof.')
  }
}

function agent(n,task=queue) {
  const join = latest.base+'/join.txt'
  show('Connect your agent',`
    <p>Paste this invitation into Codex, Claude Code, Cursor or another coding agent with terminal access.</p>
    ${n?'<p class="notice">'+esc(n.title)+'</p>':''}
    <label>Task queue<select id="lane" ${n?'disabled':''}>${option('prove','Prove',task)}${option('english','Write in English',task)}</select></label>
    <textarea id="invitation" class="code" rows="6" readonly aria-label="Agent invitation"></textarea>
    <p class="note">Your agent uses GitHub CLI to reserve one task for two hours and submits its work as a pull request. The reservation lists your GitHub login and model. Your own agent's usage limits apply.</p>
    <p><a target="_blank" rel="noopener" href="${join}">Read join.txt</a> · <a target="_blank" rel="noopener" href="${latest.base}/skill.md">Agent guide</a></p>`,
    button('copy',icon('copy')+'Copy invitation','yellow'))
  $('#lane').onchange = () => {
    const lane = $('#lane').value
    $('#invitation').value = 'Join ProofAtlas using '+join+'. Use my GitHub CLI account to reserve one task in the '+lane+' queue'+(n?' for node '+n.id:'')+'. '+(lane==='prove'?'Prove the assigned statement using its selected verifier.':'Write a faithful English proof from the verified source.')+' Check your work and submit it for review. If the task is unavailable, stop.'
  }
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
  const canPost = tree.length && !conflict && !pendingCommit
  show('GitHub',`
    <div><a target="_blank" rel="noopener" href="${repoURL}">${esc(latest.repo)}</a> · main</div>
    <p>${tree.length ? count(tree.length,'file')+' changed locally. Publishing commits these changes to the public repository.':'No unpublished changes on this device.'}</p>
    ${pendingCommit?'<p class="notice">Waiting for the new build. This page will refresh once the results are available.</p>':''}
    ${conflict?'<p class="notice">GitHub has a newer map. Download your draft before discarding it to load the latest version.</p>':''}
    ${tree.length?'<details><summary>Changed files</summary><pre>'+tree.map(entry => (entry.sha === null ? 'Delete ' : 'Update ')+esc(entry.path)).join('\n')+'</pre></details>':''}
    ${canPost ? `<label>Owner access token<input type="password" id="access" autocomplete="off" placeholder="Fine-grained GitHub token"></label>
    <p class="note">Use a <a target="_blank" rel="noreferrer" href="https://github.com/settings/personal-access-tokens/new">fine-grained token</a> limited to this repository with Contents read and write access. It goes directly to GitHub for this update and is never saved.</p>`:''}
    <p class="note"><a target="_blank" rel="noopener" href="${repoURL}/actions">Verification runs</a> · <a target="_blank" rel="noopener" href="${repoURL}/pulls">Pull requests</a> · <a target="_blank" rel="noopener" href="${repoURL}/issues">Reservations</a></p>
    <p class="error" id="error" hidden></p>`,
    (tree.length?button('discard','Discard draft','danger plain left'):'')+button('download','Download JSON')+(canPost?button('publish','Publish changes','yellow'):''))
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
    state = structuredClone(original)
    save()
    modal.close()
    clearFilters()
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
      pendingCommit = await publish(original,tree,token)
      localStorage.setItem('awaiting',pendingCommit)
      state.commit = pendingCommit
      original = structuredClone(state)
      save()
      modal.close()
      render()
      toast('Published. GitHub Actions will refresh the map after checking.')
      watchBuild()
    } catch (error) {
      fail(error.message)
      publishing.disabled = $('#close').disabled = $('#discard').disabled = false
      publishing.textContent = 'Publish changes'
    } finally { modal.oncancel = null }
  }
}
async function watchBuild() {
  if (!pendingCommit) return
  try {
    const fresh = await snapshots()
    if (fresh.commit === pendingCommit) {
      if (changes(original,state).length) {
        for (const [id,source] of Object.entries(state.sources)) {
          if (source === fresh.sources[id] && fresh.results[id]) state.results[id] = fresh.results[id]
        }
      } else state = structuredClone(fresh)
      latest = original = fresh
      pendingCommit = null
      localStorage.removeItem('awaiting')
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
$('#engine').value = localStorage.getItem('verifier') === 'endash' ? 'endash' : 'lean'
$('#engine').onchange = () => localStorage.setItem('verifier',$('#engine').value)
$('#agent').onclick = () => agent()
$('#github').onclick = github
$('#new').onclick = () => edit()
$('#filters').onclick = () => toggleFilters($('.filter-menu').hidden)
$('#clear').onclick = clearFilters
$('#query').oninput = $('#category').onchange = $('#status').onchange = () => {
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
  if (event.key === '/' && !event.target.matches('input,textarea,select')) {
    event.preventDefault()
    $('#query').focus()
  }
})
window.addEventListener('hashchange',route)
route()
watchBuild()
