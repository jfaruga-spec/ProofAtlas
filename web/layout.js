// In map coordinates each dot and its caption occupy one padded rectangle.
const width = 54
const height = 54
const inset = 46
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y)
const positioned = point => Number.isFinite(point.x) && Number.isFinite(point.y)

// A new label can only meet one in its own grid cell or a neighboring cell.
function occupancy() {
  const cells = new Map()
  function place(point) {
    const x = Math.floor(point.x / width)
    const y = Math.floor(point.y / height)
    const key = x + ',' + y
    // Ungrouped labels are fixed and can already share a cell.
    if (!cells.has(key)) cells.set(key, [])
    cells.get(key).push(point)
  }
  function free(point) {
    const x = Math.floor(point.x / width)
    const y = Math.floor(point.y / height)
    for (let i = x - 1; i <= x + 1; i++) {
      for (let j = y - 1; j <= y + 1; j++) {
        const nearby = cells.get(i + ',' + j)
        if (nearby?.some(other => Math.abs(other.x - point.x) < width && Math.abs(other.y - point.y) < height)) return false
      }
    }
    return true
  }
  return { place, free }
}

function outsideDepth(point, others) {
  let depth = 0
  for (const other of others) depth = Math.max(depth, other.radius - distance(point, other))
  return depth
}

function slots(region, others, extent) {
  const { center, groups } = region
  const choices = []
  function add(x, y) {
    const point = { x, y }
    let growth = 0
    for (const group of groups) growth = Math.max(growth, distance(point, group) + inset - group.radius)
    // Prefer a small circle, then a point clear of unrelated problems.
    const depth = outsideDepth(point, others)
    const penalty = depth > 0 ? 125 + Math.min(depth, 150) : 0
    choices.push({ point, cost: 5 * growth + penalty + distance(point, center) / 4 })
  }
  for (let i = -extent; i <= extent; i++) {
    for (let j = -extent; j <= extent; j++) add(center.x + i * width, center.y + j * height)
  }
  // The narrow crescent outside another circle may contain no grid point.
  if (groups.length === 1) {
    const radius = groups[0].radius - inset - 1
    for (let i = 0; i < 24; i++) {
      const angle = Math.PI * i / 12
      add(center.x + Math.round(radius * Math.cos(angle)), center.y + Math.round(radius * Math.sin(angle)))
    }
  }
  return choices.sort((a, b) => b.cost - a.cost)
}

function fill(region, problems, occupied) {
  const { groups, nodes } = region
  const others = problems.filter(problem => !groups.includes(problem))
  const pending = []
  for (const node of nodes) {
    const fits = positioned(node) && groups.every(group => distance(node, group) + inset <= group.radius)
    if (fits && !outsideDepth(node, others) && occupied.free(node)) occupied.place(node)
    else pending.push(node)
  }

  let choices = []
  let extent = Math.ceil(Math.sqrt(nodes.length))
  for (const node of pending) {
    let point
    do {
      // Grow the search only when existing or ungrouped labels fill the region.
      if (!choices.length) {
        choices = slots(region, others, extent)
        extent *= 2
      }
      point = choices.pop().point
    } while (!occupied.free(point))
    Object.assign(node, point)
    occupied.place(node)
    for (const group of groups) group.radius = Math.max(group.radius, Math.ceil(distance(node, group) + inset))
  }
}

export function arrange(atlas) {
  const problems = atlas.problems ?? []
  if (!problems.length) return
  const byId = new Map(problems.map(problem => [problem.id, problem]))
  const counts = new Map(problems.map(problem => [problem, 0]))
  const occupied = occupancy()
  const regions = new Map()
  for (const node of atlas.nodes) {
    const ids = [...new Set(node.problemIds)].filter(id => byId.has(id)).sort()
    if (!ids.length) {
      if (positioned(node)) occupied.place(node)
      continue
    }
    // A membership set has exactly one region, even if its IDs arrive in different orders.
    const key = JSON.stringify(ids)
    if (!regions.has(key)) regions.set(key, { groups: ids.map(id => byId.get(id)), nodes: [] })
    const region = regions.get(key)
    region.nodes.push(node)
    for (const group of region.groups) counts.set(group, counts.get(group) + 1)
  }

  for (const [index, problem] of problems.entries()) {
    if (!positioned(problem)) Object.assign(problem, { x: index * 320, y: 0 })
    problem.radius = Math.max(210, Math.ceil(inset + 43 * Math.sqrt(counts.get(problem))))
  }

  // Put the shared regions first. Every parent must reach at least the common
  // center even after a drag separates the original circles.
  const ordered = [...regions.values()].sort((a, b) => b.groups.length - a.groups.length)
  for (const region of ordered) {
    const { groups } = region
    const x = groups.reduce((sum, group) => sum + group.x, 0) / groups.length
    const y = groups.reduce((sum, group) => sum + group.y, 0) / groups.length
    region.center = { x, y }
    for (const group of groups) group.radius = Math.max(group.radius, Math.ceil(distance(region.center, group) + inset))
  }
  for (const region of ordered) fill(region, problems, occupied)
}
// Follow the requested movement until the first boundary, including in an
// intersection. Starting at a legal point keeps the full segment inside.
export function tether(origin, target, areas, padding = inset) {
  const dx = target.x-origin.x, dy = target.y-origin.y
  const length = Math.hypot(dx,dy)
  if (!length || !areas.length) return target
  let allowed = length
  for (const area of areas) {
    const x = origin.x-area.x, y = origin.y-area.y
    const radius = Math.max(0,area.radius-Math.min(padding,area.radius*.4))
    const projection = (x*dx+y*dy)/length
    const reach = Math.sqrt(Math.max(0,radius**2-(x*dy-y*dx)**2/length**2))
    allowed = Math.min(allowed,Math.max(0,reach-projection))
  }
  if (allowed>=length) return target
  const ratio = Math.max(0,allowed-1)/length
  return {x:origin.x+dx*ratio,y:origin.y+dy*ratio}
}
