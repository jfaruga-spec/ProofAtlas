// A local reading aid. Only the formal source goes to the verifier.
const quote = value => '“' + value.trim() + '”'
const compact = value => value.trim().replace(/\s+/gu, ' ')
const groupEnd = { '(': ')', '[': ']', '{': '}', '⟨': '⟩', '⦃': '⦄', '«': '»', '"': '"' }

// Keep strings and quoted identifiers intact. Lean block comments can nest.
function stripComments(source) {
  let depth = 0
  let closing = ''
  let result = ''
  for (let i = 0; i < source.length; i++) {
    const ch = source[i]
    if (closing) {
      result += ch
      if (closing === '"' && ch === '\\' && i + 1 < source.length) result += source[++i]
      else if (ch === closing) closing = ''
    } else if (source.startsWith('/-', i)) {
      if (!depth) result += ' '
      depth++
      i++
    } else if (depth && source.startsWith('-/', i)) {
      depth--
      i++
    } else if (depth) {
      if (ch === '\n') result += ch
    } else if (source.startsWith('--', i)) {
      const end = source.indexOf('\n', i)
      if (end < 0) break
      i = end
      result += '\n'
    } else {
      if (ch === '"' || ch === '«') closing = groupEnd[ch]
      result += ch
    }
  }
  return result
}

// Split only at the outer level, e.g. not on the colon in (x : α).
function splitOuter(text, separator, firstOnly = false) {
  const parts = []
  const stack = []
  let start = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    const end = stack.at(-1)
    if (ch === end) stack.pop()
    else if (end === '"' || end === '»') {
      if (end === '"' && ch === '\\') i++
    } else if (groupEnd[ch]) stack.push(groupEnd[ch])
    else if (!stack.length && text.startsWith(separator, i)) {
      parts.push(text.slice(start, i).trim())
      i += separator.length - 1
      start = i + 1
      if (firstOnly) break
    }
  }
  parts.push(text.slice(start).trim())
  return parts
}

function list(items) {
  if (items.length <= 1) return items.join('')
  return items.slice(0, -1).join(', ') + ' and ' + items.at(-1)
}

const relations = [
  [' ↔ ', 'if and only if'], [' <-> ', 'if and only if'], [' ∨ ', 'or'], [' ∧ ', 'and'],
  [' = ', 'equals'], [' ≠ ', 'is different from'], [' ∈ ', 'belongs to'],
  [' ∉ ', 'does not belong to'], [' ≤ ', 'is at most'], [' ≥ ', 'is at least'],
  [' < ', 'is less than'], [' > ', 'is greater than'], [' ∣ ', 'divides']
]

function proposition(text, depth = 0) {
  if (depth >= 8) return text
  const read = part => proposition(part, depth + 1)
  if (/^[∀∃]/u.test(text)) {
    const [binder, body] = splitOuter(text.slice(1), ',', true)
    if (!body) return text
    if (text.startsWith('∀')) return 'for every ' + binder + ', ' + read(body)
    if (text.startsWith('∃!')) return 'there is a unique ' + binder.slice(1).trim() + ' such that ' + read(body)
    return 'there exists ' + binder + ' such that ' + read(body)
  }
  if (/^(?:let|fun|match|if|by)\b/u.test(text)) return text
  const [premise, result] = splitOuter(text, text.includes(' → ') ? ' → ' : ' -> ', true)
  if (result) return 'if ' + read(premise) + ', then ' + read(result)
  for (const [symbol, words] of relations) {
    const parts = splitOuter(text, symbol)
    if (parts.length === 2) return read(parts[0]) + ' ' + words + ' ' + read(parts[1])
  }
  if (text.startsWith('¬')) return 'it is false that ' + text.slice(1).trim()
  return text
}

const types = new Map([
  ['Nat', 'natural number'], ['ℕ', 'natural number'], ['Int', 'integer'], ['ℤ', 'integer'],
  ['Real', 'real number'], ['ℝ', 'real number'], ['Prop', 'proposition'], ['Type', 'type']
])

function context(parameters) {
  const result = []
  let rest = parameters.trim()
  while (rest) {
    const match = rest.match(/^\(([^()]*)\)|^\{([^{}]*)\}|^\[([^\[\]]*)\]/u)
    if (!match) {
      result.push('Work with the parameters ' + quote(rest) + '.')
      break
    }
    rest = rest.slice(match[0].length).trim()
    if (match[3]) {
      result.push('Assume an instance of ' + match[3] + '.')
      continue
    }
    const binder = match[1] ?? match[2]
    const [names, type] = splitOuter(binder, ':', true)
    const variables = names.split(/\s+/u)
    const noun = types.get(type)
    if (noun) {
      const article = noun === 'integer' ? 'an ' : 'a '
      const label = variables.length === 1 ? article + noun : noun + 's'
      result.push('Let ' + list(variables) + ' be ' + label + '.')
    } else if (type && /^h\w*$/u.test(names) && /[=≤≥≠∈∧∨↔∀∃¬]| [<>] /u.test(type)) {
      result.push('Assume that ' + proposition(type) + ' (' + names + ').')
    } else {
      result.push('Let ' + list(variables) + (type ? ' have type ' + type : ' be given') + '.')
    }
  }
  return result.join(' ')
}

const basicSteps = new Map([
  ['rfl', 'The two sides agree by definition.'], ['refl', 'Apply reflexivity.'],
  ['assumption', 'Use a matching hypothesis.'], ['trivial', 'Discharge the goal directly.'],
  ['constructor', 'Apply the constructor and prove its remaining obligations.'],
  ['left', 'Prove the left alternative.'], ['right', 'Prove the right alternative.'],
  ['symm', 'Reverse the goal by symmetry.'], ['contradiction', 'Derive a contradiction from the hypotheses.'],
  ['exfalso', 'It suffices to derive a contradiction.'], ['decide', 'Compute the decision procedure.'],
  ['native_decide', 'Run the compiled decision procedure.'], ['ring', 'Normalize both sides as polynomials.'],
  ['omega', 'Solve the integer or natural number constraints using arithmetic.'],
  ['tauto', 'Use propositional logic.'], ['aesop', 'Search for a proof with Aesop.'],
  ['intros', 'Introduce the variables and hypotheses.'], ['ext', 'Apply extensionality.'],
  ['calc', 'Chain the following steps.'], ['cbn', 'Reduce the expressions by computation.'],
  ['dosen_cut', 'Use the adjunction identities to simplify the composite.'],
  ['grind', 'Combine the available facts using automated reasoning.'],
  ['done', 'All goals have been discharged.']
])

function termProof(term) {
  if (term === 'rfl' || term === 'trivial') return basicSteps.get(term)
  const lambda = term.match(/^fun\s+(.+?)\s*(?:=>|↦)\s*(.+)$/u)
  if (lambda) return 'Introduce ' + lambda[1] + ' and return ' + quote(lambda[2]) + '.'
  if (term.startsWith('⟨') && term.endsWith('⟩')) {
    const fields = splitOuter(term.slice(1, -1), ',')
    return 'Construct the result from ' + list(fields.map(quote)) + '.'
  }
  if (/^[\p{L}_][\p{L}\p{N}_'.]*$/u.test(term)) return 'The result follows from ' + term + '.'
  return 'Use the proof term ' + quote(term) + '.'
}

const commands = new Map([
  ['intro', 'Introduce'], ['intros', 'Introduce'], ['rintro', 'Introduce and unpack'],
  ['apply', 'Apply'], ['refine', 'Refine the goal using'], ['use', 'Choose the witness'],
  ['unfold', 'Unfold'], ['change', 'Restate the goal as'], ['show', 'Show'],
  ['cases', 'Split into cases on'], ['rcases', 'Decompose'], ['induction', 'Proceed by induction on'],
  ['by_contra', 'Assume the negation for a contradiction, naming it'], ['by_cases', 'Distinguish cases on'],
  ['specialize', 'Specialize'], ['ext', 'Apply extensionality with'], ['revert', 'Generalize over'],
  ['subst', 'Substitute for'], ['obtain', 'Extract'], ['let', 'Set'], ['trans', 'Use transitivity through']
])

const automation = new Map([
  ['simp', 'Simplify'], ['simp_all', 'Simplify the goal and all hypotheses'], ['dsimp', 'Simplify by definition'],
  ['norm_num', 'Evaluate numerical expressions'], ['ring_nf', 'Normalize polynomial expressions'],
  ['linarith', 'Use linear arithmetic'], ['nlinarith', 'Use nonlinear arithmetic']
])

const certificates = new Map([
  ['cas_matrix_eq', 'the matrix identity'], ['cas_snf', 'the Smith normal form'],
  ['cas_homology', 'the homology of the chain complex'], ['cas_cech_p1', 'Čech cohomology on the projective line'],
  ['cas_ext', 'the resolution for Ext or Tor'], ['cas_ext_mul', 'the Yoneda product'],
  ['cas_spectral_seq', 'the spectral sequence computation'], ['cas_bar_tor', 'Tor using the bar construction'],
  ['cas_hochschild', 'Hochschild homology'], ['cas_cotangent', 'cotangent cohomology'],
  ['cas_group', 'the group computation'], ['cas_hilbert', 'the graded algebra computation'],
  ['cas_derham', 'algebraic de Rham cohomology'], ['cas_cyclic', 'cyclic homology'],
  ['cas_lefschetz', 'the Frobenius trace calculation'], ['cas_theta', 'the theta identity'],
  ['cas_stepanov', 'the auxiliary polynomial construction'], ['cas_smith', 'the valuation ring calculation'],
  ['cas_resultant', 'the resultant calculation'], ['cas_gauss', 'the Fourier–Gauss calculation'],
  ['cas_pca', 'the combinator reduction'], ['cas_trace', 'the computation trace'],
  ['cas_realizer', 'the proposed realizer']
])

function step(text, engine) {
  if (basicSteps.has(text)) return basicSteps.get(text)
  const split = text.indexOf(' ')
  const command = split < 0 ? text : text.slice(0, split)
  const args = split < 0 ? '' : text.slice(split + 1)
  if (engine === 'Endash' && certificates.has(command)) {
    const input = args ? ' with input ' + quote(args) : ''
    return 'Check the algebraic certificate for ' + certificates.get(command) + input + '.'
  }
  if (automation.has(command)) {
    const suffix = args.replace(/^only \[(.*)\]/u, 'using only $1').replace(/^\[(.*)\]/u, 'using $1')
    return automation.get(command) + (suffix ? ' ' + suffix : '') + '.'
  }
  if (args && command === 'exact') return termProof(args)
  if (args && commands.has(command)) return commands.get(command) + ' ' + args.replace(/ with$/u, '') + '.'
  if (command === 'rw' || command === 'rewrite') {
    const rewrite = args.match(/^\[(.*)\](.*)$/u)
    if (rewrite) {
      const rules = splitOuter(rewrite[1], ',').map(rule => rule.replace(/^(←|<-)\s*(.*)$/u, '$2 backwards'))
      return 'Rewrite using ' + list(rules) + rewrite[2] + '.'
    }
  }
  if (command === 'have' || command === 'suffices') {
    const [claim, proof] = splitOuter(args, ':=', true)
    const prefix = command === 'have' ? 'Establish ' : 'It suffices to prove '
    if (!proof || proof === 'by') return prefix + claim + '.'
    return prefix + claim + '. ' + (proof.startsWith('by ') ? 'Use ' + quote(proof) + '.' : termProof(proof))
  }
  return 'The ' + engine + ' step is ' + quote(text) + '.'
}

function tacticLine(line, engine) {
  let text = compact(line)
  let prefix = ''
  if (text.startsWith('·')) {
    prefix = 'Subgoal. '
    text = text.slice(1).trim()
  }
  const branch = text.match(/^(?:case |\| )(.+?)\s*(?:=>|↦)\s*(.*)$/u)
  if (branch) {
    prefix = 'Case ' + branch[1] + '. '
    text = branch[2]
  }
  if (!text) return prefix.trim()
  return prefix + splitOuter(text, '<;>').map(segment =>
    splitOuter(segment, ';').filter(Boolean).map(part => step(part, engine)).join(' ')
  ).join(' For every resulting goal, proceed as follows. ')
}

function renderDeclaration(kind, source, engine) {
  const [signature, proof] = splitOuter(source, ':=', true)
  const [head, statement] = splitOuter(compact(signature), ':', true)
  if (!statement || !proof) return engine + ' declaration\n' + kind + ' ' + source
  const name = kind === 'example' ? '' : head.match(/^(?:«[^»]+»|[^\s({\[]+)/u)?.[0] ?? ''
  const heading = kind[0].toUpperCase() + kind.slice(1) + (name ? ' ' + name : '')
  const assumptions = context(head.slice(name.length))
  const claim = 'We prove that ' + proposition(statement) + '.'
  const body = /^by\b/u.test(proof)
    ? proof.slice(2).split('\n').filter(line => line.trim()).map(line => tacticLine(line, engine)).join(' ')
    : termProof(compact(proof))
  return [heading, [assumptions, claim].filter(Boolean).join(' '), body].join('\n\n')
}

function translate(source, engine) {
  if (typeof source !== 'string' || !source.trim()) return ''
  const code = stripComments(source.replace(/\r\n?/gu, '\n'))
  const command = /^[ \t]*(?:@\[[^\]\n]*\][ \t]+)*(?:(?:private|protected|noncomputable|unsafe|local|scoped)\s+)*(theorem|lemma|example|def|abbrev|structure|class|inductive|instance|namespace|section|open|end|variable|axiom|attribute|import|#\w+)\b/gmu
  const starts = [...code.matchAll(command)]
  const entries = []
  for (const [i, match] of starts.entries()) {
    if (!['theorem', 'lemma', 'example'].includes(match[1])) continue
    const declaration = code.slice(match.index + match[0].length, starts[i + 1]?.index).trim()
    entries.push(renderDeclaration(match[1], declaration, engine))
  }
  if (!entries.length) return 'No theorem or lemma was recognized. ' + engine + ' source follows.\n\n' + source.trim()
  return ['Automatically translated from ' + engine + '.', ...entries].join('\n\n')
}

export function translateLean(source) {
  return translate(source, 'Lean 4')
}

export function translateEndash(source) {
  return translate(source, 'Endash')
}
