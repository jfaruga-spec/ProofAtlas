import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const endash = fileURLToPath(new URL('./verifiers/node_modules/@hotdocx/endash-kernel/bin/endash-cli.cjs', import.meta.url))
const endashLibrary = fileURLToPath(new URL('./verifiers/node_modules/@hotdocx/endash-stdlib/en/', import.meta.url))
const lean = process.env.LEAN_BIN || 'lean'
const singleFile = process.argv[2]
const reportOnly = singleFile === '--report'

// Skip strings and nested comments before looking for actual declarations.
// Kernel checking is authoritative. The source checks restrict the submission
// format and give quick, explicit feedback for incomplete drafts.
function tokens(source) {
  let text = ''
  let depth = 0
  let quoted = false
  for (let i = 0; i < source.length; i++) {
    const pair = source.slice(i, i + 2)
    if (quoted) {
      if (source[i] === '\\') i++
      else if (source[i] === '"') quoted = false
    } else if (pair === '/-') {
      depth++
      i++
      text += ' '
    } else if (depth && pair === '-/') {
      depth--
      i++
    } else if (depth) {
      if (source[i] === '\n') text += '\n'
    } else if (pair === '--') {
      const newline = source.indexOf('\n', i)
      if (newline < 0) break
      i = newline
      text += '\n'
    } else if (source[i] === '"') {
      quoted = true
      text += ' '
    } else {
      text += source[i]
    }
  }
  return text
}

function checkFormat(source, engine) {
  const code = tokens(source)
  const forbidden = code.match(/#|\b(?:sorry|admit|sorryAx|axiom|axioms|postulate|unsafe|partial|opaque|native_decide|run_tac|run_cmd|macro|macro_rules|elab|elab_rules|initialize|builtin_initialize|syntax|set_option|implemented_by|extern)\b/)
  if (forbidden) throw new Error('Unsupported in a submitted proof: ' + forbidden[0])
  if (engine === 'lean') {
    for (const match of code.matchAll(/^\s*import\s+(\S+)/gm)) {
      if (!/^(?:Init|Std)(?:\.|$)/.test(match[1])) {
        throw new Error('This runner provides Lean core and Std. Unsupported import: ' + match[1])
      }
    }
  }
  const names = Array.from(code.matchAll(/^\s*(?:theorem|lemma)\s+([\p{L}_][\p{L}\p{N}_'.]*)/gmu), match => match[1])
  if (!names.length) throw new Error('Include a named theorem at the top level.')
  return names
}

function run(binary, args, cwd) {
  const { status, error, stdout, stderr } = spawnSync(binary, args, {
    cwd,
    encoding: 'utf8',
    timeout: 120000,
    maxBuffer: 1024 * 1024,
    windowsHide: true
  })
  if (error?.code === 'ETIMEDOUT') throw new Error('Checking exceeded 120 seconds.')
  if (error?.code === 'ENOENT') throw new Error('Lean is missing. Install the version in lean-toolchain.')
  if (error) throw error
  const output = [stdout, stderr].filter(Boolean).join('\n').trim()
  if (status !== 0) {
    if (args.includes('--json') && output.startsWith('{')) throw new Error(JSON.parse(output).error || output)
    throw new Error(output || 'The prover stopped without a result.')
  }
  return output
}

function checkLean(source, names, temp) {
  const queries = names.map(name => '#print axioms ' + name)
  const filename = join(temp, 'Submission.lean')
  writeFileSync(filename, [source, ...queries, ''].join('\n'))
  // Keep the repository as cwd so elan selects the pinned lean-toolchain.
  const output = run(lean, ['-j1', filename], process.cwd())
  const trusted = new Set(['propext', 'Classical.choice', 'Quot.sound'])
  for (const name of names) {
    if (output.includes("'" + name + "' does not depend on any axioms")) continue
    const marker = "'" + name + "' depends on axioms: ["
    const start = output.indexOf(marker)
    if (start < 0) throw new Error('No kernel report for ' + name + '. Use a top-level theorem outside a namespace.')
    const end = output.indexOf(']', start)
    if (end < 0) throw new Error('Incomplete kernel report for ' + name)
    const used = output.slice(start + marker.length, end).split(',').map(s => s.trim())
    const unsupported = used.filter(axiom => !trusted.has(axiom))
    if (unsupported.length) throw new Error('Unapproved axiom dependency: ' + unsupported.join(', '))
  }
}

function checkEndash(source, names, temp) {
  if (!existsSync(endash)) throw new Error('Install Endash with npm ci --ignore-scripts --prefix scripts/verifiers.')
  writeFileSync(join(temp, 'Submission.en'), source)
  const output = run(process.execPath, [
    endash, 'check', 'Submission.en', '--strict-axioms', '--include', endashLibrary, '--json'
  ], temp)
  const report = JSON.parse(output)
  if (!report.ok || !report.axiomFree || names.some(name => !report.declaredNames.includes(name))) {
    throw new Error('Expected a named, axiom-free theorem at the top level.')
  }
}

function verify(file) {
  const engine = extname(file) === '.lean' ? 'lean' : 'endash'
  const result = { engine, status: 'failed', sha256: '', message: '' }
  const temp = mkdtempSync(join(tmpdir(), 'atlas-'))
  try {
    if (!lstatSync(file).isFile()) throw new Error('Expected a regular proof file.')
    const contents = readFileSync(file)
    result.sha256 = createHash('sha256').update(contents).digest('hex')
    const source = new TextDecoder('utf-8', { fatal: true }).decode(contents)
    const names = checkFormat(source, engine)
    if (engine === 'lean') checkLean(source, names, temp)
    else checkEndash(source, names, temp)
    result.status = 'verified'
    result.message = engine === 'lean' ? 'Checked by Lean 4.' : 'Checked by Endash with strict axioms.'
  } catch (error) {
    result.message = error.message.replaceAll(temp, '').slice(0, 4000)
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
  return result
}

const isProof = file => /\.(lean|en)$/.test(file)
if (singleFile && !reportOnly) {
  if (!isProof(singleFile)) throw new Error('Expected a .lean or .en file')
  const result = verify(resolve(singleFile))
  console.log(JSON.stringify(result, null, 2))
  if (result.status !== 'verified') process.exitCode = 1
} else {
  const results = Object.create(null)
  const files = existsSync('proofs') ? readdirSync('proofs').filter(isProof).sort() : []
  for (const file of files) {
    const id = basename(file, extname(file))
    if (results[id]) throw new Error('Keep one source file per node: ' + id)
    results[id] = verify(join('proofs', file))
  }
  const report = JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2) + '\n'
  if (reportOnly) {
    process.stdout.write(report)
  } else {
    writeFileSync('verification.json', report)
    process.stdout.write(report)
    if (Object.values(results).some(result => result.status !== 'verified')) process.exitCode = 1
  }
}
