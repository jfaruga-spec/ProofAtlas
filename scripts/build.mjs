import { buildSync } from 'esbuild'
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, lstatSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

process.chdir(fileURLToPath(new URL('../', import.meta.url)))
const repo = process.env.GITHUB_REPOSITORY || 'jfaruga-spec/ProofAtlas'
const [owner, name] = repo.split('/')
const base = 'https://' + owner.toLowerCase() + '.github.io/' + name
const read = path => readFileSync(path, 'utf8')
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const atlas = JSON.parse(read('atlas.json'))
if (atlas.problems === undefined) atlas.problems = []
if (!Array.isArray(atlas.problems)) throw Error('Expected an array of problems')
const report = existsSync('verification.json')
  ? JSON.parse(read('verification.json')) : { results: {} }
let commit = process.env.GITHUB_SHA || ''
if (!commit) {
  try {
    commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore','pipe','ignore'] }).trim()
  } catch { /* Local development before the first commit */ }
}

const byId = new Map(atlas.nodes.map(node => [node.id, node]))
const categories = new Map(atlas.categories.map(item => [item.id, item.name]))
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
if (byId.size !== atlas.nodes.length || categories.size !== atlas.categories.length) throw Error('Duplicate ID')
for (const [id, title] of categories) {
  if (!uuid.test(id) || !title?.trim()) throw Error('Invalid category')
}
const problemIds = new Set()
for (const problem of atlas.problems) {
  const { id, name, statement, x, y, radius } = problem ?? {}
  if (typeof id !== 'string' || !uuid.test(id) || typeof name !== 'string' || !name.trim()
      || (statement !== undefined && typeof statement !== 'string')
      || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(radius) || radius <= 0) {
    throw Error('Invalid problem ' + id)
  }
  if (problemIds.has(id)) throw Error('Duplicate problem ID ' + id)
  problemIds.add(id)
}
const sources = {}
const english = {}
const draftHashes = {}
const reviews = {}
const trackedTexts = []
const permitted = new Set(['.gitkeep'])
const complete = new Set()
function visit(node, path = new Set()) {
  if (complete.has(node.id)) return
  if (path.has(node.id)) throw Error('Circular dependency for ' + node.title)
  path.add(node.id)
  for (const id of node.dependencies) {
    if (!byId.has(id)) throw Error('Unknown dependency ' + id)
    visit(byId.get(id), path)
  }
  path.delete(node.id)
  complete.add(node.id)
}
for (const node of atlas.nodes) {
  const {id, categoryId, title, kind, engine, statement, x, y} = node
  if (!uuid.test(id) || !categories.has(categoryId) || !title.trim() || !statement.trim()
      || !Number.isFinite(x) || !Number.isFinite(y) || !Array.isArray(node.dependencies)
      || !['lean','endash'].includes(engine)
      || !['lemma','theorem','subproof','definition','proposition'].includes(kind)) {
    throw Error('Invalid node ' + id)
  }
  if (node.problemIds === undefined) node.problemIds = []
  if (!Array.isArray(node.problemIds) || new Set(node.problemIds).size !== node.problemIds.length
      || node.problemIds.some(problemId => !problemIds.has(problemId))) {
    throw Error('Invalid problem IDs for node ' + id)
  }
  visit(node)
  if (kind === 'definition') continue
  const proof = id + (engine === 'lean' ? '.lean' : '.en')
  permitted.add(proof)
  permitted.add(id + '.md')
  if (!existsSync('proofs/' + proof)) continue
  const source = readFileSync('proofs/' + proof)
  sources[id] = source.toString('utf8')
  const hash = sha256(source)
  const result = report.results[id]
  if (result?.sha256 !== hash || result?.engine !== engine) delete report.results[id]
  if (existsSync('proofs/' + id + '.md')) {
    const draft = readFileSync('proofs/' + id + '.md')
    const [header, ...lines] = draft.toString('utf8').split(/\r?\n/)
    const body = lines.join('\n').trim()
    if (header === '<!-- source-sha256: ' + hash + ' -->' && body && report.results[id]?.status === 'verified') {
      english[id] = body
      draftHashes[id] = sha256(draft)
    } else if (process.env.GITHUB_EVENT_NAME === 'pull_request' && header === '<!-- source-sha256: ' + hash + ' -->' && !body) {
      throw Error('Empty English explanation for ' + id)
    }
  }
}
for (const { id, goalId } of atlas.problems) {
  if (goalId === undefined) continue
  const goal = byId.get(goalId)
  if (!goal || goal.kind === 'definition' || !goal.problemIds.includes(id)) {
    throw Error('Problem ' + id + ' must link to a proof node in that problem')
  }
}
if (existsSync('proofs')) for (const file of readdirSync('proofs')) {
  if (!permitted.has(file) || !lstatSync('proofs/' + file).isFile()) throw Error('Unlinked file in proofs/ ' + file)
  if (file.endsWith('.md')) trackedTexts.push('proofs/' + file)
}
const digestPattern = /^[a-f0-9]{64}$/
if (existsSync('reviews')) for (const file of readdirSync('reviews')) {
  if (file === '.gitkeep') continue
  const id = file.slice(0, -5)
  const path = 'reviews/' + file
  if (!file.endsWith('.json') || !permitted.has(id + '.md') || !lstatSync(path).isFile()) {
    throw Error('Unlinked review file ' + file)
  }
  trackedTexts.push(path)
  const { sourceSha256, draftSha256, category, english: text } = JSON.parse(read(path)) ?? {}
  if (typeof sourceSha256 !== 'string' || !digestPattern.test(sourceSha256)
      || typeof draftSha256 !== 'string' || !digestPattern.test(draftSha256)
      || typeof category !== 'string' || !category.trim() || typeof text !== 'string' || !text.trim()) {
    throw Error('Invalid library review for ' + id)
  }
  // Only current, verified drafts have a draft hash. Preserve the exact bytes
  // of the metadata line and line endings when matching a librarian's review.
  if (draftHashes[id] === draftSha256 && report.results[id]?.sha256 === sourceSha256) {
    reviews[id] = { sourceSha256, draftSha256, category: category.trim(), english: text.trim() }
  }
}
mkdirSync('dist', { recursive: true })
cpSync('web', 'dist', { recursive: true })
for (const file of ['join.txt','skill.md']) {
  writeFileSync('dist/' + file, read(file).replaceAll('__REPO__', repo).replaceAll('__BASE_URL__', base))
}
writeFileSync('dist/.nojekyll', '')
writeFileSync('dist/verification.json', JSON.stringify(report))
const snapshot = JSON.stringify({
  repo, base, commit, atlas, sources, english, draftHashes, reviews,
  trackedTexts: trackedTexts.sort(), results: report.results
})
writeFileSync('dist/data.json', snapshot)

// Ship the matching interface and initial data in the same response. Older
// cached modules or unavailable storage must not block the first interaction.
const bundle = buildSync({
  entryPoints: ['web/app.js'],
  bundle: true,
  format: 'iife',
  target: 'es2020',
  write: false
}).outputFiles[0].text
const html = read('web/index.html')
  .replace('<link rel="stylesheet" href="./style.css">', () => '<style>' + read('web/style.css') + '</style>')
  .replace('<script type="module" src="./app.js"></script>', '')
  .replace('</body>', () => [
    '<script type="application/json" id="initialData">' + snapshot.replaceAll('<', '\\u003c') + '</script>',
    '<script>' + bundle + '</script>',
    '</body>'
  ].join('\n'))
writeFileSync('dist/index.html', html)
console.log('Built ' + atlas.nodes.length + ' nodes for ' + repo)
