import { tether } from './layout.js'
const $ = selector => document.querySelector(selector)
const canvas = $('#canvas')
let scale = 1
let offset = {x: 0, y: 0}
let visible = []
let regions = []
let boundaries = []
let updateProblem
let drag
let moved = false
let updateNode
const pointers = new Map()
const center = () => ({x:canvas.clientWidth/2, y:canvas.clientHeight/2})

function transform() {
  const c = center()
  $('#plane').style.transform = 'translate(' + (c.x+offset.x) + 'px,' + (c.y+offset.y) + 'px) scale(' + scale + ')'
  $('#scale').textContent = Math.round(100*scale) + '%'
  $('#plane').classList.toggle('compact',scale < .68)
  $('#plane').style.setProperty('--inverse',Math.min(4,1/scale))
  $('#plane').style.setProperty('--magnify',Math.max(1,Math.min(3.8,1/scale)))
  placeLabels(c)
  $('#workspace').style.backgroundPosition = offset.x + 'px ' + offset.y + 'px'
}

// Use the space alongside the outer circles for long problem names. Keep
// labels inside on narrow screens and when another circle blocks the way.
function placeLabels(c) {
  const tags = document.querySelectorAll('.region > span')
  const gap = Math.min(256,Math.max(180,c.x*.42))
  const busy = []
  for (const [i,p] of regions.entries()) {
    const tag = tags[i]
    if (!tag) continue
    tag.className = ''
    if (c.x < 445 || scale>1 || regions.length>100) continue
    const x = c.x+offset.x+p.x*scale
    const y = c.y+offset.y+p.y*scale
    const r = p.radius*scale
    const dir = x<c.x?-1:1
    for (const side of [dir,-dir]) {
      const labelX = x+side*(r+gap/2+12)
      if (labelX-gap/2<12 || labelX+gap/2>2*c.x-12 || y<88 || y>2*c.y-82) continue
      if (busy.some(item=>Math.abs(labelX-item.x)<gap && Math.abs(y-item.y)<70)) continue
      if (regions.some(q=>q!==p && Math.abs(c.x+offset.x+q.x*scale-labelX)<gap/2+q.radius*scale
        && Math.abs(c.y+offset.y+q.y*scale-y)<q.radius*scale+22)) continue
      tag.className = side<0?'west':'east'
      busy.push({x:labelX,y})
      break
    }
  }
}

function zoom(next, point = center()) {
  const c = center()
  next = Math.min(4, Math.max(.005, next))
  for (const axis of ['x','y']) offset[axis] += (point[axis]-c[axis]-offset[axis]) * (1-next/scale)
  scale = next
  transform()
}

export function fit() {
  const c = center()
  scale = 1
  offset = {x:0, y:0}
  if (visible.length || regions.length) {
    let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity
    for (const n of visible) {
      left = Math.min(left,n.x)
      right = Math.max(right,n.x)
      top = Math.min(top,n.y)
      bottom = Math.max(bottom,n.y)
    }
    left -= 85
    right += 85
    top -= 36
    bottom += 90
    for (const p of regions) {
      left = Math.min(left,p.x-p.radius)
      right = Math.max(right,p.x+p.radius)
      bottom = Math.max(bottom,p.y+p.radius)
      top = Math.min(top,p.y-p.radius-26)
    }
    scale = Math.max(.005, Math.min(1, (2*c.x-38)/(right-left), (2*c.y-182)/(bottom-top)))
    offset = {x:-(left+right)*scale/2, y:-(top+bottom)*scale/2}
  }
  transform()
}

export function locationFor(nodes, problems = []) {
  const occupied = new Set(nodes.map(n => Math.round(n.x/186)+','+Math.round(n.y/166)))
  for (let radius = 0; ; radius++) {
    for (let x = -radius; x <= radius; x++) {
      for (let y = -radius; y <= radius; y++) {
        if (Math.max(Math.abs(x),Math.abs(y)) !== radius || occupied.has(x+','+y)) continue
        if (problems.some(p => Math.hypot(x*186-p.x,y*166-p.y)<p.radius+65)) continue
        return {x:x*186,y:y*166}
      }
    }
  }
}

function lines() {
  const byId = new Map(visible.map(n => [n.id,n]))
  const edges = ['<defs><marker id="tip" markerWidth="7" markerHeight="7" refX="6" refY="3" orient="auto"><path d="M0 0 6 3 0 6Z" fill="#82867c"/></marker></defs>']
  for (const node of visible) {
    for (const id of node.dependencies) {
      const dep = byId.get(id)
      if (!dep) continue
      const angle = Math.atan2(node.y-dep.y,node.x-dep.x)
      const x = Math.cos(angle)*14
      const y = Math.sin(angle)*14
      edges.push(`<path d="M${dep.x+x} ${dep.y+y} L${node.x-x} ${node.y-y}" fill="none" stroke="#929589" stroke-width="1.25" marker-end="url(#tip)"/>`)
    }
  }
  $('#edges').innerHTML = edges.join('')
}

export function problemHue(index) {
  return [41,208,156,276,12,184,333][index % 7]
}

export function draw(nodes, label, open, onMove, problems, editProblem, onMoveProblem, editing = false, allProblems = problems) {
  boundaries = allProblems
  canvas.classList.toggle('editing',editing)
  drag = null
  pointers.clear()
  updateNode = onMove
  updateProblem = onMoveProblem
  regions = problems
  const circles = problems.map(p => {
    const region = document.createElement('button')
    region.className = 'region'
    region.dataset.id = p.id
    region.style.left = p.x + 'px'
    region.style.top = p.y + 'px'
    region.style.width = region.style.height = p.radius*2 + 'px'
    region.style.setProperty('--tint','hsl('+p.hue+' 86% 60% / .14)')
    region.style.setProperty('--outline','hsl('+p.hue+' 63% 45% / .7)')
    region.style.setProperty('--shade','hsl('+p.hue+' 77% 23%)')
    const tag = document.createElement('span')
    tag.textContent = p.name
    region.style.setProperty('--hue',p.hue)
    region.classList.toggle('info',p.type==='information')
    region.classList.toggle('has-nodes',p.total>0)
    const stats = document.createElement('small')
    stats.textContent = p.type==='information' ? 'Information · '+p.total : p.total+(p.total===1?' node':' nodes')+' · '+p.verified+' verified'
    tag.append(stats)
    if (p.reports) {
      const reports = document.createElement('small')
      reports.className = 'region-reports'
      reports.textContent = p.reports+(p.reports===1?' report':' reports')
      tag.append(reports)
    }
    region.append(tag)
    region.title = p.name + (editing ? ' · Drag to move or click to open' : ' · Open problem')
    region.onclick = event => {
      if (!moved || event.detail === 0) editProblem(p.id)
    }
    const ring = document.createElement('div')
    ring.className = 'cluster'
    ring.style.left = region.style.left
    ring.style.top = region.style.top
    region.style.left = region.style.top = '0'
    ring.append(region)
    for (const [i,child] of (p.children || []).entries()) {
      const sub = document.createElement('button')
      sub.dataset.id = child.id
      sub.className = 'satellite'+(child.type==='information'?' info':'')
      sub.title = child.name+' · Open subcircle'
      sub.setAttribute('aria-label',sub.title)
      sub.style.setProperty('--hue',problemHue(i))
      sub.style.left = (child.x-p.x)+'px'
      sub.style.top = (child.y-p.y)+'px'
      sub.style.width = sub.style.height = child.radius*2+'px'
      sub.onclick = event => {
        if (!moved || event.detail===0) editProblem(child.id)
      }
      ring.append(sub)
    }
    return ring
  })
  $('#regions').replaceChildren(...circles)
  visible = nodes
  const fragment = document.createDocumentFragment()
  for (const n of nodes) {
    const button = document.createElement('button')
    button.className = 'node ' + n.status
    button.dataset.id = n.id
    button.style.left = n.x + 'px'
    button.style.top = n.y + 'px'
    button.title = n.title + ' · ' + n.kind + ' · ' + n.status
    button.setAttribute('aria-label', button.title)
    button.innerHTML = label(n)
    button.onclick = event => {
      if (!moved || event.detail === 0) open(n)
    }
    fragment.append(button)
  }
  $('#nodes').replaceChildren(fragment)
  lines()
  transform()
}

function local(event) {
  const rect = canvas.getBoundingClientRect()
  return {x:event.clientX-rect.left,y:event.clientY-rect.top}
}
function separation() {
  const [a,b] = pointers.values()
  return Math.max(1,Math.hypot(a.x-b.x,a.y-b.y))
}
canvas.onpointerdown = event => {
  if (event.button !== 0) return
  const point = local(event)
  pointers.set(event.pointerId, point)
  const target = event.target.closest('.node,.region,.satellite')
  const movable = canvas.classList.contains('editing') && target && !target.classList.contains('satellite')
  const problem = movable && target.classList.contains('region')
  const node = movable && (problem ? regions : visible).find(item => item.id === target?.dataset.id)
  ;(target || canvas).setPointerCapture(event.pointerId)
  moved = false
  if (pointers.size > 1) {
    drag = { distance:separation(), scale }
    moved = true
  } else {
    const members = problem ? visible.filter(n => n.problemIds.includes(node.id)).map(n => ({
      n, x:n.x, y:n.y, element:$('#nodes [data-id="'+n.id+'"]')
    })) : []
    const areas = !node || problem ? [] : node.areas?.length ? node.areas : boundaries.filter(p=>node.problemIds.includes(p.id))
    drag = {point, target:problem?target.parentElement:target, node, problem, areas, members, origin:{...(node || offset)}}
  }
}
canvas.onpointermove = event => {
  if (!pointers.has(event.pointerId) || !drag) return
  const point = local(event)
  pointers.set(event.pointerId, point)
  if (drag.distance) {
    if (pointers.size === 2) zoom(drag.scale * separation()/drag.distance)
    return
  }
  const dx = point.x-drag.point.x
  const dy = point.y-drag.point.y
  if (!moved && Math.hypot(dx,dy)<4) return
  moved = true
  if (drag.node) {
    const destination = {x:Math.round(drag.origin.x+dx/scale),y:Math.round(drag.origin.y+dy/scale)}
    const padding = drag.node.factor ? 46*drag.node.factor : 46
    Object.assign(drag.node,tether(drag.origin,destination,drag.areas,padding))
    drag.target.style.left = drag.node.x + 'px'
    drag.target.style.top = drag.node.y + 'px'
    for (const item of drag.members) {
      const factor = scale * item.n.problemIds.length
      item.n.x = Math.round(item.x + dx/factor)
      item.n.y = Math.round(item.y + dy/factor)
      item.element.style.left = item.n.x + 'px'
      item.element.style.top = item.n.y + 'px'
    }
    lines()
  } else if (!drag.target) {
    offset = {x:drag.origin.x+dx,y:drag.origin.y+dy}
    transform()
  }
}
canvas.onpointercancel = canvas.onpointerup = event => {
  pointers.delete(event.pointerId)
  if (moved && drag?.node) {
    if (drag.problem) updateProblem(drag.node)
    else updateNode(drag.node)
  }
  if (!pointers.size) drag = null
}
canvas.addEventListener('wheel', event => {
  event.preventDefault()
  zoom(scale * Math.exp(-event.deltaY*.0015),local(event))
}, {passive:false})
$('#plus').onclick = () => zoom(scale*1.25)
$('#minus').onclick = () => zoom(scale/1.25)
$('#scale').onclick = () => zoom(1)
$('#fit').onclick = fit
$('#fullscreen').onclick = () => {
  const expanded = $('#workspace').classList.toggle('full')
  $('#fullscreen').title = expanded ? 'Exit expanded view' : 'Expand map'
  $('#fullscreen').setAttribute('aria-label',$('#fullscreen').title)
}
if (typeof ResizeObserver === 'function') new ResizeObserver(transform).observe(canvas)
else window.addEventListener('resize',transform)
