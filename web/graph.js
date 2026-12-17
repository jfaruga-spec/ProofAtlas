const $ = selector => document.querySelector(selector)
const canvas = $('#canvas')
let scale = 1
let offset = {x: 0, y: 0}
let visible = []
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
  $('#workspace').style.backgroundPosition = offset.x + 'px ' + offset.y + 'px'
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
  if (visible.length) {
    let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity
    for (const n of visible) {
      left = Math.min(left,n.x)
      right = Math.max(right,n.x)
      top = Math.min(top,n.y)
      bottom = Math.max(bottom,n.y)
    }
    scale = Math.max(.005, Math.min(1, (2*c.x-40)/(right-left+170), (2*c.y-180)/(bottom-top+160)))
    offset = {x:-(left+right)*scale/2, y:-(top+bottom+48)*scale/2}
  }
  transform()
}

export function locationFor(nodes) {
  const occupied = new Set(nodes.map(n => Math.round(n.x/186)+','+Math.round(n.y/166)))
  for (let radius = 0; ; radius++) {
    for (let x = -radius; x <= radius; x++) {
      for (let y = -radius; y <= radius; y++) {
        if (Math.max(Math.abs(x),Math.abs(y)) === radius && !occupied.has(x+','+y)) return {x:x*186,y:y*166}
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

export function draw(nodes, label, open, onMove) {
  updateNode = onMove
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
  const target = event.target.closest('.node')
  const node = visible.find(item => item.id === target?.dataset.id)
  ;(target || canvas).setPointerCapture(event.pointerId)
  moved = false
  if (pointers.size > 1) {
    drag = { distance:separation(), scale }
    moved = true
  } else {
    drag = {point, target, node, origin:{...(node || offset)}}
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
    drag.node.x = Math.round(drag.origin.x+dx/scale)
    drag.node.y = Math.round(drag.origin.y+dy/scale)
    drag.target.style.left = drag.node.x + 'px'
    drag.target.style.top = drag.node.y + 'px'
    lines()
  } else {
    offset = {x:drag.origin.x+dx,y:drag.origin.y+dy}
    transform()
  }
}
canvas.onpointercancel = canvas.onpointerup = event => {
  pointers.delete(event.pointerId)
  if (moved && drag?.node) updateNode(drag.node)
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
new ResizeObserver(transform).observe(canvas)
