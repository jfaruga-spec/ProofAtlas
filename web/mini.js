import { arrange, tether } from './layout.js'
import { icon } from './art.js'

const palette = [43, 203, 151, 273, 15, 328]
let nextMarker = 0

function element(parent, tag, className) {
  const item = document.createElement(tag)
  item.className = className
  if (tag === 'button') item.type = 'button'
  parent.append(item)
  return item
}

// Coordinates on a problem page are independent of the global proof map.
function position(groups, points) {
  const members = points.filter(point=>point.problemIds.length)
  const loose = points.filter(point=>!point.pinned && !point.problemIds.length)
  const pinned = points.filter(point=>point.pinned && !point.problemIds.length)
  arrange({problems:groups,nodes:[...members,...pinned]})
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
  function include(x, y, w, h) {
    left = Math.min(left, x - w)
    right = Math.max(right, x + w)
    top = Math.min(top, y - h)
    bottom = Math.max(bottom, y + h)
  }
  for (const point of pinned) include(point.x,point.y,81,46)
  for (const group of groups) include(group.x, group.y, group.radius, group.radius)
  if (loose.length) {
    // Keep proofs without a subproblem outside all circles, on the same canvas.
    const adjacent = groups.length || pinned.length
    const cols = adjacent
      ? Math.ceil(loose.length / Math.max(Math.sqrt(loose.length), Math.floor((bottom - top) / 110)))
      : Math.ceil(Math.sqrt(loose.length))
    const rows = Math.ceil(loose.length / cols)
    const startX = adjacent ? right + 114 : 0
    const centerY = adjacent ? (top + bottom) / 2 : 0
    loose.forEach((point, i) => {
      point.x = startX + (i % cols) * 168
      point.y = centerY + (Math.floor(i / cols) - (rows - 1) / 2) * 110
      include(point.x, point.y, 81, 46)
    })
  }
  const x = (left+right)/2, y = (top+bottom)/2
  let radius = 150
  for (const item of [...groups,...points]) radius = Math.max(radius,Math.hypot(item.x-x,item.y-y)+(item.radius || 22)+32)
  return {left,top,right,bottom,x,y,radius}
}

export function localMap(subproblems,nodes,positions) {
  const groups = subproblems.map(group => ({...group}))
  const localIds = new Set(groups.map(group => group.id))
  const points = nodes.map(node => {
    const {x, y} = positions?.[node.id] || {}
    return {
      ...node, x, y, pinned: Number.isFinite(x) && Number.isFinite(y),
      problemIds: (node.subproblemIds || []).filter(id => localIds.has(id))
    }
  })
  return {groups,points,bounds:position(groups,points)}
}

export function mountMini(container, {
  problem, subproblems, nodes, openSubproblem, openNode, moveSubproblem, addSubproblem,
  editing = false, positions = {}, moveNode
}) {
  const root = element(container, 'div', 'mini-map')
  root.classList.toggle('mini-edit', editing)
  root.setAttribute('role', 'region')
  root.setAttribute('aria-label', problem.name + ' proof map')
  if (!subproblems.length && !nodes.length) {
    const empty = element(root, 'div', 'mini-empty')
    const motif = element(empty, 'div', 'mini-motif')
    motif.setAttribute('aria-hidden', 'true')
    motif.innerHTML = '<i></i><i></i><i></i>'
    const add = element(empty, 'button', 'mini-add')
    add.innerHTML = icon('agent') + 'Invite Map Maker'
    add.onclick = () => addSubproblem()
    return () => root.remove()
  }

  const {groups,points} = localMap(subproblems,nodes,positions)
  const byId = new Map(points.map(point => [point.id, point]))
  const canvas = element(root, 'div', 'mini-canvas')
  canvas.tabIndex = 0
  canvas.setAttribute('aria-label', 'Pan with arrow keys, zoom with plus or minus, fit with Home')
  const plane = element(canvas, 'div', 'mini-plane')
  const outer = element(plane,'div','mini-outer')
  const buttons = new Map()
  const items = new Map()
  const instruction = editing ? '. Shift and arrow keys move this item.' : ''
  for (const [index, group] of groups.entries()) {
    const button = element(plane, 'button', 'mini-group')
    buttons.set(group, button)
    items.set(button, group)
    button.dataset.id = group.id
    button.classList.toggle('info',group.type==='information')
    button.style.setProperty('--mini-hue', palette[index % palette.length])
    button.title = group.name + (editing ? ' · Drag to move' : '')
    button.setAttribute('aria-label', 'Open subproblem ' + group.name + instruction)
    element(button, 'span', 'mini-tag').textContent = group.name
    button.onclick = event => {
      if (!moved || event.detail === 0) openSubproblem(group.id)
    }
  }

  const marker = 'mini-tip-' + nextMarker++
  const links = element(plane, 'div', 'mini-links')
  links.innerHTML = `<svg aria-hidden="true"><defs>
    <marker id="${marker}" orient="auto" markerWidth="8" markerHeight="8" refX="4" refY="4">
      <path d="M1 1L7 4L1 7Z" fill="#747a71"/>
    </marker></defs>
    <path class="mini-path" marker-mid="url(#${marker})" fill="none" stroke="#899083" stroke-width="1.25" vector-effect="non-scaling-stroke"/>
  </svg>`
  const path = links.querySelector('.mini-path')
  for (const point of points) {
    const button = element(plane, 'button', 'mini-node')
    buttons.set(point, button)
    items.set(button, point)
    button.dataset.id = point.id
    button.dataset.status = point.status || 'open'
    button.title = [point.title, point.kind, button.dataset.status].join(' · ')
    button.setAttribute('aria-label', button.title + instruction)
    element(button, 'span', 'mini-dot')
    element(button, 'span', 'mini-caption').textContent = point.title
    button.onclick = event => {
      if (!moved || event.detail === 0) openNode(point.id)
    }
  }

  let bounds
  function layout() {
    bounds = position(groups, points)
    outer.style.left = bounds.x+'px'
    outer.style.top = bounds.y+'px'
    outer.style.width = outer.style.height = bounds.radius*2+'px'
    for (const [item, button] of buttons) {
      button.style.left = item.x + 'px'
      button.style.top = item.y + 'px'
      if (button.classList.contains('mini-group')) button.style.width = button.style.height = 2 * item.radius + 'px'
    }
    const lines = []
    for (const dst of points) {
      for (const id of dst.dependencies || []) {
        const src = byId.get(id)
        if (!src) continue
        const x = src.x + (dst.x - src.x) * .59
        const y = src.y + (dst.y - src.y) * .59
        lines.push(`M${src.x} ${src.y} L${x} ${y} L${dst.x} ${dst.y}`)
      }
    }
    path.setAttribute('d', lines.join(' '))
  }

  let zoom = 1, left = 0, top = 0
  const center = () => ({x: canvas.clientWidth / 2, y: canvas.clientHeight / 2})
  const tools = element(root, 'div', 'mini-tools')
  function control(label, symbol, action) {
    const button = element(tools, 'button', 'mini-control')
    button.title = label
    button.setAttribute('aria-label', label)
    button.innerHTML = symbol
    button.onclick = action
    return button
  }
  control('Zoom out', icon('minus'), () => zoomTo(zoom / 1.3))
  const percent = control('Reset to 100%', '', () => zoomTo(1))
  control('Zoom in', icon('plus'), () => zoomTo(zoom * 1.3))
  control('Fit to view', icon('fit'), fit)

  function paint() {
    plane.style.transform = `translate(${left}px, ${top}px) scale(${zoom})`
    plane.style.setProperty('--mini-scale', zoom)
    plane.style.setProperty('--mini-inverse', 1 / zoom)
    plane.classList.toggle('mini-dense', zoom < .33)
    canvas.style.backgroundPosition = left + 'px ' + top + 'px'
    percent.textContent = Math.round(100 * zoom) + '%'
  }
  function fit() {
    const {x, y} = center()
    if (!x || !y) return
    zoom = Math.max(.001, Math.min(1, (2 * x - 40) / (2*bounds.radius), (2 * y - 70) / (2*bounds.radius)))
    left = x - (bounds.left + bounds.right) * zoom / 2
    top = y - 18 - (bounds.top + bounds.bottom) * zoom / 2
    paint()
  }
  function zoomTo(value, origin = center(), destination = origin) {
    const next = Math.min(4, Math.max(.001, value))
    left = destination.x - (origin.x - left) * next / zoom
    top = destination.y - (origin.y - top) * next / zoom
    zoom = next
    paint()
  }

  const contacts = new Map()
  let moved = false
  let drag
  function local(event) {
    const rect = canvas.getBoundingClientRect()
    return {x: event.clientX - rect.left, y: event.clientY - rect.top}
  }
  function pinch() {
    const [a, b] = contacts.values()
    return {x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y))}
  }
  function shift(item, x, y, pinned = true) {
    if (byId.get(item.id) === item) {
      item.pinned = pinned
      const areas = groups.filter(group=>item.problemIds.includes(group.id))
      const limited = tether(item,{x,y},areas.length?areas:[bounds])
      x = limited.x
      y = limited.y
    } else for (const node of points) {
      if (!node.problemIds.includes(item.id)) continue
      node.x += (x - item.x) / node.problemIds.length
      node.y += (y - item.y) / node.problemIds.length
    }
    item.x = x
    item.y = y
    layout()
  }
  function commit(item) {
    if (byId.get(item.id) === item) moveNode(item.id, item.x, item.y)
    else {
      const placements = {}
      for (const p of points) if (p.pinned && p.problemIds.includes(item.id)) placements[p.id] = {x:p.x,y:p.y}
      moveSubproblem(item.id, item.x, item.y,placements)
    }
  }
  canvas.onpointerdown = event => {
    if (event.button !== 0 || contacts.size === 2) return
    const point = local(event)
    const button = event.target.closest('button')
    const item = editing ? items.get(button) : null
    ;(button || canvas).setPointerCapture(event.pointerId)
    contacts.set(event.pointerId, point)
    if (contacts.size === 2) {
      if (drag?.item && moved) shift(drag.item, drag.x, drag.y, drag.pinned)
      moved = true
      drag = null
    } else {
      moved = false
      drag = { point, item, button, x: item?.x ?? left, y: item?.y ?? top, pinned: item?.pinned }
    }
  }
  canvas.onpointermove = event => {
    if (!contacts.has(event.pointerId)) return
    const point = local(event)
    const prev = contacts.size === 2 ? pinch() : null
    contacts.set(event.pointerId, point)
    if (prev) {
      const current = pinch()
      zoomTo(zoom * current.distance / prev.distance, prev, current)
      return
    }
    if (!drag) return
    const dx = point.x - drag.point.x, dy = point.y - drag.point.y
    if (!moved && Math.hypot(dx, dy) < 4) return
    moved = true
    if (drag.item) {
      shift(drag.item, Math.round(drag.x + dx / zoom), Math.round(drag.y + dy / zoom))
    } else if (!drag.button) {
      left = drag.x + dx
      top = drag.y + dy
      paint()
    }
  }
  function finish(event) {
    if (!contacts.delete(event.pointerId)) return
    const last = drag
    drag = null
    if (!moved || !last?.item) return
    if (event.type === 'pointerup') commit(last.item)
    else shift(last.item, last.x, last.y, last.pinned)
  }
  canvas.onpointerup = canvas.onpointercancel = canvas.onlostpointercapture = finish
  canvas.onwheel = event => {
    event.preventDefault()
    zoomTo(zoom * Math.exp(-event.deltaY * .002), local(event))
  }
  canvas.onkeydown = event => {
    const dirs = {ArrowLeft: [-1,0], ArrowRight: [1,0], ArrowUp: [0,-1], ArrowDown: [0,1]}
    if (event.ctrlKey || event.metaKey || event.altKey) return
    if (event.key === 'Home') fit()
    else if (['+', '='].includes(event.key)) zoomTo(zoom * 1.3)
    else if (event.key === '-') zoomTo(zoom / 1.3)
    else if (dirs[event.key]) {
      const [x,y] = dirs[event.key]
      const item = items.get(event.target)
      if (editing && event.shiftKey && item) {
        shift(item, item.x + x * 20, item.y + y * 20)
        commit(item)
      } else {
        left -= x * 36
        top -= y * 36
        paint()
      }
    } else return
    event.preventDefault()
  }
  canvas.addEventListener('focusin', event => {
    if (!event.target.matches('button:focus-visible')) return
    const rect = event.target.getBoundingClientRect()
    const frame = canvas.getBoundingClientRect()
    const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2
    if (x < frame.left + 20 || x > frame.right - 20 || y < frame.top + 20 || y > frame.bottom - 55) {
      left += frame.left + frame.width / 2 - x
      top += frame.top + frame.height / 2 - y
      paint()
    }
  })
  layout()
  fit()
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(fit) : null
  if (observer) observer.observe(canvas)
  else window.addEventListener('resize', fit)
  return () => {
    observer?.disconnect()
    window.removeEventListener('resize', fit)
    root.remove()
  }
}
