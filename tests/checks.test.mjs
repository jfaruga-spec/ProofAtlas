import test from 'node:test'
import assert from 'node:assert/strict'
import { claimKey, records } from '../scripts/checks.mjs'

const user = id => ({ id, login: 'user-' + id, type: 'User' })
const owner = user(1)
const proposer = user(2)
const solver = user(3)
const checker = user(4)
const id = '1c6b7b17-4786-4b99-983d-3813bf91c117'
const node = { id, kind: 'lemma', engine: 'lean', title: 'Claim', statement: 'Initial statement', dependencies: [] }
const digest = 'a'.repeat(64)
const replacement = 'b'.repeat(64)

function propose({ author = proposer, ...metadata } = {}) {
  const history = records(owner.id)
  history.apply({ sha: 'proposal', author, nodes: [node], ...metadata })
  return history
}

function upload(history, overrides = {}) {
  history.apply({
    sha: 'proof', author: solver,
    sources: [{ id, digest, engine: node.engine }],
    ...overrides
  })
}

function snapshot(history, { claim = node, source, status = 'verified', hash = source, engine = claim.engine } = {}) {
  const results = status && source ? { [id]: { status, sha256: hash, engine } } : {}
  return history.snapshot({ nodes: [claim] }, { [id]: source }, results)[id]
}

function decision(part, target, author = checker, verdict = 'approve') {
  const queue = 'check' + part
  return {
    sha: queue + '-commit',
    author,
    branch: 'proofatlas/' + queue + '/' + id + '-42',
    lease: {
      number: 42, user: author,
      title: 'ProofAtlas lease ' + queue + ' ' + id,
      body: 'ProofAtlas reservation\n'
    },
    decision: {
      id, part, data: { target, decision: verdict, note: 'Checked the hypotheses and conclusion.' }
    }
  }
}

function approvedStatement() {
  const history = propose()
  history.apply(decision('statement', snapshot(history).statementTarget))
  return history
}

function approvedProof() {
  const history = approvedStatement()
  upload(history)
  history.apply(decision('proof', snapshot(history, { source: digest }).proofTarget))
  return history
}

test('the statement and proof require separate decisions for the exact revision', () => {
  const history = propose()
  upload(history)
  const pending = snapshot(history, { source: digest })
  assert.match(pending.statementTarget, /^[0-9a-f]{64}$/)
  assert.equal(pending.proofTarget, null)
  assert.throws(() => history.apply(decision('proof', pending.statementTarget)))
  history.apply(decision('statement', pending.statementTarget))
  const ready = snapshot(history, { source: digest })
  assert.equal(ready.statement.decision, 'approve')
  assert.match(ready.proofTarget, /^[0-9a-f]{64}$/)
  assert.notEqual(ready.proofTarget, pending.statementTarget)
  assert.equal(ready.proof, undefined)
  history.apply(decision('proof', ready.proofTarget))
  const reviewed = snapshot(history, { source: digest })
  assert.equal(reviewed.proof.decision, 'approve')
  assert.equal(reviewed.proof.id, checker.id)
  assert.throws(() => history.apply(decision('proof', ready.proofTarget, user(5))))
})

test('a revised statement needs a mathematical change and a fresh review target', () => {
  const history = propose()
  const original = snapshot(history).statementTarget
  history.apply(decision('statement', original, checker, 'revise'))
  assert.equal(snapshot(history).statement.decision, 'revise')
  assert.throws(() => history.apply(decision('statement', original)))
  const revised = { ...node, statement: 'Corrected statement' }
  history.apply({ sha: 'correction', author: proposer, nodes: [revised] })
  const pending = snapshot(history, { claim: revised })
  assert.notEqual(pending.statementTarget, original)
  assert.equal(pending.statement, undefined)
  assert.throws(() => history.apply(decision('statement', original)))
  history.apply(decision('statement', pending.statementTarget))
  assert.equal(snapshot(history, { claim: revised }).statement.decision, 'approve')
})

test('a replacement proof retires its previous review and preserves the approved statement', () => {
  const history = approvedStatement()
  upload(history)
  const before = snapshot(history, { source: digest })
  history.apply(decision('proof', before.proofTarget, checker, 'revise'))
  assert.equal(snapshot(history, { source: digest }).proof.decision, 'revise')
  upload(history, { sha: 'replacement', sources: [{ id, engine: 'lean', digest: replacement }] })
  const pending = snapshot(history, { source: replacement })
  assert.deepEqual(pending.statement, before.statement)
  assert.notEqual(pending.proofTarget, before.proofTarget)
  assert.equal(pending.proof, undefined)
  assert.throws(() => history.apply(decision('proof', before.proofTarget)))
  history.apply(decision('proof', pending.proofTarget))
  upload(history, { sha: 'restore-original' })
  const restored = snapshot(history, { source: digest })
  assert.equal(restored.proof, undefined)
  assert.notEqual(restored.proofTarget, before.proofTarget)
})

test('missing, failed or mismatched verification hides proof decisions and review targets', () => {
  const history = approvedProof()
  for (const result of [{ status: null }, { status: 'failed' }, { hash: replacement }, { engine: 'endash' }]) {
    const current = snapshot(history, { source: digest, ...result })
    assert.equal(current.statement.decision, 'approve')
    assert.equal(current.proof, undefined)
    assert.equal(current.proofTarget, null)
  }
  assert.equal(snapshot(history, { source: digest }).proof.decision, 'approve')
  assert.throws(() => snapshot(history, { source: replacement }), /history/)
  assert.throws(() => snapshot(history, { claim: { ...node, statement: 'Other' }, source: digest }), /history/)
})

test('proposers, solvers, their lease holders and assignees are ineligible by numeric account ID', () => {
  const history = propose({ lease: { user: user(5) }, assignees: [6] })
  const target = snapshot(history).statementTarget
  for (const actor of [proposer, user(5), user(6)]) {
    assert.throws(() => history.apply(decision('statement', target, actor)), /different GitHub account/)
  }
  history.apply(decision('statement', target))
  upload(history, { lease: { user: user(7) }, assignees: [8] })
  const proofTarget = snapshot(history, { source: digest }).proofTarget
  for (const actor of [proposer, { ...solver, login: 'renamed' }, user(5), user(6), user(7), user(8)]) {
    assert.throws(() => history.apply(decision('proof', proofTarget, actor)), /different GitHub account/)
  }
})

test('Checker requires an independent human, matching reservation and valid standalone decision', () => {
  const history = propose()
  const target = snapshot(history).statementTarget
  const valid = decision('statement', target)
  assert.throws(() => history.apply({ ...valid, author: { ...checker, type: 'Bot' } }))
  assert.throws(() => history.apply({ ...valid, branch: 'unrelated' }))
  for (const patch of [{ user: solver }, { title: 'Other task' }, { pull_request: {} }, { body: '' }, { number: 51 }]) {
    assert.throws(() => history.apply({ ...valid, lease: { ...valid.lease, ...patch } }))
  }
  for (const patch of [{ decision: 'pass' }, { note: '  ' }, { id: owner.id }]) {
    const invalid = decision('statement', target)
    Object.assign(invalid.decision.data, patch)
    assert.throws(() => history.apply(invalid))
  }
  assert.equal(snapshot(history).statement, undefined)
})

test('legacy nodes default to Standard and moving or regrouping nodes preserves both decisions', () => {
  const history = approvedProof()
  const moved = { ...node, taskType: 'standard', x: 42, y: -7, categoryId: 'new', problemIds: ['p'], subproblemIds: ['s'] }
  const original = snapshot(history, { source: digest })
  assert.equal(claimKey(moved), claimKey(node))
  history.apply({ sha: 'layout', author: user(9), nodes: [moved] })
  assert.deepEqual(snapshot(history, { claim: moved, source: digest }), original)
})

test('changes to mathematical content clear both decisions and engine changes detach the old source', () => {
  for (const patch of [
    { statement: 'Edited' }, { taskType: 'research' }, { taskType: 'computational' },
    { dependencies: ['prerequisite'] }, { kind: 'theorem' }, { engine: 'endash' }
  ]) {
    const history = approvedProof()
    const old = snapshot(history, { source: digest })
    const claim = { ...node, ...patch }
    history.apply({ sha: 'edit', author: user(9), nodes: [claim] })
    const fresh = snapshot(history, { claim, source: patch.engine ? undefined : digest })
    assert.notEqual(fresh.statementTarget, old.statementTarget)
    assert.equal(fresh.statement, undefined)
    assert.equal(fresh.proof, undefined)
    assert.equal(fresh.proofTarget, null)
    assert.throws(() => history.apply(decision('statement', old.statementTarget)))
  }
})

test('the owner can submit a complete new lemma but still needs a successful formal check', () => {
  const proposal = propose({ author: owner })
  assert.equal(snapshot(proposal).statement, undefined)
  const history = propose({ author: owner, sources: [{ id, engine: node.engine, digest }] })
  const failed = snapshot(history, { source: digest, status: 'failed' })
  assert.equal(failed.proof, undefined)
  assert.equal(failed.proofTarget, null)
  const accepted = snapshot(history, { source: digest })
  assert.equal(accepted.statement.admin, true)
  assert.equal(accepted.proof.admin, true)
  assert.equal(accepted.proof.id, owner.id)
  upload(history, { sha: 'external-replacement', sources: [{ id, engine: 'lean', digest: replacement }] })
  const external = snapshot(history, { source: replacement })
  assert.equal(external.statement, undefined)
  assert.equal(external.proof, undefined)
})

test('the owner exception applies only to the owner’s own upload', () => {
  const history = approvedStatement()
  upload(history, { author: owner })
  assert.equal(snapshot(history, { source: digest }).proof.admin, true)
  for (const submission of [
    { author: { ...solver, login: owner.login } },
    { author: owner, lease: { user: solver } },
    { author: solver, lease: { user: owner } }
  ]) {
    const proposed = propose({ author: owner })
    upload(proposed, submission)
    const pending = snapshot(proposed, { source: digest })
    assert.equal(pending.statement, undefined)
    assert.equal(pending.proof, undefined)
  }
})
