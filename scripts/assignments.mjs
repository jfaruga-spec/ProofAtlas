import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const nonempty = value => typeof value === 'string' && value.trim().length > 0
const fields = ['id','queue','scopeId','statement','title']

export function validateAssignment(task,atlas,expectedId) {
  if (!task || Object.keys(task).sort().join() !== fields.join() ||
      typeof task.id!=='string' || !uuid.test(task.id) || expectedId !== task.id ||
      !['search','calculate'].includes(task.queue) ||
      !nonempty(task.title) || !nonempty(task.statement)) {
    throw Error('Use the assignment template with the assigned ID, a title, instructions and search or calculate.')
  }
  const groups = [...atlas.problems,...(atlas.subproblems || [])]
  const scope = groups.find(p=>p.id===task.scopeId)
  if (!scope || scope.type==='information' ||
      (scope.problemId && !atlas.problems.some(p=>p.id===scope.problemId && p.type!=='information'))) {
    throw Error('Choose a proof problem or subproblem for this assignment.')
  }
  if ([...groups,...atlas.nodes,...atlas.categories].some(item=>item.id===task.id)) throw Error('Assignment ID already in use.')
  return task
}

export function validateAnswer(text,assignment) {
  if (!nonempty(text)) throw Error('Write the answer in the assigned Markdown file.')
  if (assignment.queue==='search') {
    const urls = text.match(/https?:\/\/[^\s<>()\]]+/gi) || []
    if (!urls.some(link=>{try { return !!new URL(link).hostname } catch { return false }}) ||
        !text.replace(/https?:\/\/\S+/gi,'').match(/[\p{Letter}\p{Number}]/u)) {
      throw Error('Explain the relevant findings and include at least one HTTP or HTTPS source link.')
    }
  } else if (assignment.queue==='calculate') {
    const sections = text.split(/^##[ \t]+/m).slice(1)
    for (const heading of ['Method','Result']) {
      if (!sections.some(s=>{
        const [title,...body] = s.split(/\r?\n/)
        return title.trim()===heading && nonempty(body.join('\n'))
      })) throw Error('Include nonempty ## Method and ## Result sections for a reproducible calculation.')
    }
  } else throw Error('Unknown assignment queue.')
  return text
}

function files(root,folder,suffix) {
  const dir = join(root,folder)
  if (!existsSync(dir)) return []
  if (!lstatSync(dir).isDirectory()) throw Error('Invalid assignment directory.')
  return readdirSync(dir).sort().map(file=>{
    const id = file.slice(0,-suffix.length)
    const path = join(dir,file)
    if (!file.endsWith(suffix) || !uuid.test(id) || !lstatSync(path).isFile()) throw Error('Invalid assignment file in '+folder)
    return [id,readFileSync(path,'utf8')]
  })
}

export function readAssignments(atlas,root='.') {
  const tasks = new Map()
  for (const [id,json] of files(root,'assignments','.json')) {
    const task = validateAssignment(JSON.parse(json),atlas,id)
    tasks.set(id,task)
  }
  for (const [id,text] of files(root,'answers','.md')) {
    const task = tasks.get(id)
    if (!task) throw Error('Answer has no matching assignment.')
    task.answer = validateAnswer(text,task)
  }
  return [...tasks.values()]
}
