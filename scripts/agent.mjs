#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { validateAssignment, validateAnswer } from './assignments.mjs';
import { mapAttestation, verifyMapSession } from './agent-map.mjs';
import { isDeepStrictEqual, parseArgs } from 'node:util';

// The ticket belongs to this process only. Neither gh nor verifiers may inherit it.
const pairTicket = process.env.PROOFATLAS_PAIR_TICKET;
delete process.env.PROOFATLAS_PAIR_TICKET;
const proposalQueues = new Set(['creator', 'design']);
const pairedQueues = new Set([...proposalQueues, 'mapmaker']);
const ttl = 2 * 60 * 60 * 1000;
const leasePrefix = 'ProofAtlas lease ';
const taskTypes = ['computational', 'standard', 'research'];
const queues = {
  checkstatement: { title: 'Statement check', check: 'statement target, decision and review note' },
  checkproof: { title: 'Proof check', check: 'verified proof target, decision and review note' },
  prove: { title: 'Proof', check: 'formal source' },
  search: { title: 'Search', check: 'research notes and source links' },
  calculate: { title: 'Calculate', check: 'reproducible calculation method and result' },
  english: { title: 'English draft', check: 'source hash and nonempty text' },
  librarian: { title: 'Library review', check: 'source and draft hashes, category and reviewed text' },
  design: { title: 'Contributor task', check: 'one scoped assignment or new proof statement' },
  creator: { title: 'New proof path', check: 'additive changes to the reserved problem' },
  mapmaker: { title: 'Map update', check: 'verified nodes, circle positions and acyclic dependencies' },
};
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

function requireThat(condition, message) {
  if (!condition) throw new Error(message);
}

function gh(args, input) {
  const result = spawnSync('gh', args, {
    input, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, GH_PROMPT_DISABLED: '1' },
  });
  if (result.error?.code === 'ENOENT') throw new Error('Install GitHub CLI and run gh auth login --web.');
  if (result.error) throw result.error;
  requireThat(result.status === 0, result.stderr.trim() || 'GitHub request failed.');
  return JSON.parse(result.stdout);
}

function api(path, method = 'GET', body) {
  const args = ['api', '--hostname', 'github.com', path, '--method', method];
  if (body) args.push('--input', '-');
  return gh(args, JSON.stringify(body));
}

function pages(path, filter = 'state=open&') {
  return gh(['api', '--hostname', 'github.com', path + '?' + filter + 'per_page=100', '--paginate', '--slurp']).flat();
}

function connect() {
  const slug = process.env.GH_REPO || gh(['repo', 'view', '--json', 'nameWithOwner']).nameWithOwner;
  requireThat(/^[\w.-]+\/[\w.-]+$/.test(slug), 'Expected a GitHub owner/repository.');
  const repo = api('repos/' + slug);
  const user = api('user');
  return { repo, user, base: 'repos/' + repo.full_name };
}

function fileFor(node) {
  requireThat(uuid.test(node.id), 'Invalid node ID.');
  requireThat(['lean', 'endash'].includes(node.engine), 'Unknown proof engine.');
  return 'proofs/' + node.id + (node.engine === 'endash' ? '.en' : '.lean');
}

function gitBlob(source) {
  return createHash('sha1').update('blob ' + source.length + '\0').update(source).digest('hex');
}

function localFile(path) {
  const folder = path.includes('/') ? path.split('/')[0] : '.';
  requireThat(lstatSync(folder).isDirectory() && lstatSync(path).isFile(), 'Expected a regular file at ' + path);
  return readFileSync(path);
}

function publishedSource(path, expectedBlob) {
  requireThat(existsSync(path), 'Missing ' + path + '. Update your clone first.');
  const source = localFile(path);
  if (gitBlob(source) === expectedBlob) return source;
  const lf = Buffer.from(source.toString('utf8').replace(/\r\n/g, '\n'));
  requireThat(gitBlob(lf) === expectedBlob, 'Local file differs from GitHub. Update ' + path + ' first.');
  return lf;
}

async function verificationReport(repo, sha) {
  const url = process.env.PROOFATLAS_VERIFICATION_URL
    || 'https://' + repo.owner.login + '.github.io/' + repo.name + '/verification.json';
  const response = await fetch(url, { signal: AbortSignal.timeout(20000), cache: 'no-store' });
  requireThat(response.ok, 'Cannot load ' + url + ' (HTTP ' + response.status + ').');
  const data = await response.json();
  requireThat(data.results && typeof data.results === 'object', 'Missing verification results.');
  requireThat(data.commit === sha, 'Published verification is behind the current branch. Retry once the site updates.');
  requireThat(data.checks && typeof data.checks === 'object', 'Missing published Checker assignments.');
  return data;
}

function nonempty(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

// Read the published file independently of local edits being prepared for review.
function originalFile(base, file, fileSha) {
  if (!fileSha) return;
  if (existsSync(file)) {
    const bytes = localFile(file);
    if (gitBlob(bytes) === fileSha) return bytes;
  }
  return Buffer.from(api(base + '/git/blobs/' + fileSha).content, 'base64');
}

function validReview(review, hashes) {
  return review?.sourceSha256 === hashes.sourceSha256 && review.draftSha256 === hashes.draftSha256
    && nonempty(review.category) && nonempty(review.english);
}

function verifiedHash(node, source, paths, result) {
  if (result?.status !== 'verified' || result.engine !== node.engine || !paths.has(source)) return;
  const hash = sha256(publishedSource(source, paths.get(source)));
  if (result.sha256 === hash) return hash;
}

function writingTask(base, queue, node, source, paths, result) {
  const sourceSha256 = verifiedHash(node, source, paths, result);
  if (!sourceSha256) return;

  const draft = 'proofs/' + node.id + '.md';
  const firstLine = '<!-- source-sha256: ' + sourceSha256 + ' -->';
  const draftSha = paths.get(draft);
  const bytes = originalFile(base, draft, draftSha);
  const [header, ...body] = (bytes?.toString('utf8') || '').split(/\r?\n/);
  const ready = header === firstLine && nonempty(body.join('\n'));
  if (queue === 'english') {
    if (!ready) return { file: draft, source, firstLine, fileSha: draftSha };
    return;
  }
  if (!ready) return;
  const file = 'reviews/' + node.id + '.json';
  const fileSha = paths.get(file);
  const hashes = { sourceSha256, draftSha256: sha256(bytes) };
  const reviewed = originalFile(base, file, fileSha);
  if (reviewed && validReview(JSON.parse(reviewed.toString('utf8')), hashes)) return;
  return { file, source, draft, draftSha, fileSha, ...hashes };
}

function pendingTasks(base) {
  const pending = new Set();
  for (const pr of pages(base + '/pulls')) {
    const branch = pr.head.ref.match(/^proofatlas\/([a-z]+\/[0-9a-f-]{36})-[\w.-]+$/i);
    if (branch) pending.add(branch[1]);
  }
  return pending;
}

function branchTip({ base, repo }) {
  return api(base + '/git/ref/heads/' + repo.default_branch).object.sha;
}

// Search and Calculate assignments are independent of formal proofs. Bind
// the lease to the exact published input so an edited task must be reclaimed.
function answerTasks(base, atlas, paths, queue, selected) {
  const tasks = new Map();
  const scopes = new Map([...atlas.problems, ...(atlas.subproblems || [])].map(item => [item.id, item]));
  for (const [file, blob] of paths) {
    const id = file.match(/^assignments\/([a-f0-9-]{36})\.json$/i)?.[1];
    if (!uuid.test(id) || (selected && id !== selected)) continue;
    const answer = 'answers/' + id + '.md';
    if (paths.has(answer)) continue;
    const assignment = JSON.parse(originalFile(base, file, blob).toString('utf8'));
    validateAssignment(assignment, atlas, id);
    if (assignment.queue !== queue) continue;
    const scope = scopes.get(assignment.scopeId);
    const parent = scope.problemId ? scopes.get(scope.problemId) : undefined;
    const key = queue + '/' + id;
    const fingerprint = sha256(JSON.stringify([queue, id, blob, scope.name, scope.statement, parent?.id, parent?.name, parent?.statement]));
    const guidance = queue === 'search'
      ? 'Find relevant information. Explain how it helps this problem and cite at least one source with an HTTP(S) URL.'
      : 'Run the specified calculation. Document reproducible steps under ## Method and the computed output under ## Result.';
    tasks.set(key, { key, queue, id, fingerprint, assignment, scope, parent,
      title: assignment.title, statement: assignment.statement, file: answer, guidance });
  }
  return tasks;
}

function approved(check) {
  return check?.statement?.decision === 'approve' && check.proof?.decision === 'approve';
}

function checkerTask({ node, queue, source, paths, check, result, user, selected }) {
  const part = queue === 'checkstatement' ? 'statement' : 'proof';
  const target = check[part + 'Target'];
  if (check[part] || !/^[0-9a-f]{64}$/.test(target || '')) return;
  if (!Number.isSafeInteger(user.id) || !Array.isArray(check.blocked)
      || check.blocked.some(id => !Number.isSafeInteger(id) || id === user.id)) {
    requireThat(!selected, 'This GitHub account is ineligible for an independent check of this node.');
    return;
  }
  const file = 'checks/' + node.id + '.' + part + '.json';
  const task = {
    file, fileSha: paths.get(file),
    template: { target, decision: '', note: '' },
    guidance: 'Review the statement for precise hypotheses, quantifiers and a meaningful conclusion.',
  };
  if (part === 'proof') {
    if (check.statement?.decision !== 'approve' || !verifiedHash(node, source, paths, result)) return;
    task.source = source;
    task.guidance = 'Compare the verified source with the approved statement. Check every assumption and the exact conclusion.';
  }
  task.guidance += ' Keep the exact target. Set decision to approve or revise and explain why in note, including any needed corrections. Submit only the assigned JSON file.';
  return task;
}

async function readBoard({ base, repo, user }, queue, selected, type) {
  const sha = branchTip({ base, repo });
  const atlas = gh(['api', '--hostname', 'github.com', base + '/contents/atlas.json?ref=' + sha,
    '-H', 'Accept: application/vnd.github.raw+json']);
  const tree = api(base + '/git/trees/' + sha + '?recursive=1');
  requireThat(!tree.truncated, 'Cannot safely list the full repository tree.');
  const paths = new Map(tree.tree.filter(entry => entry.type === 'blob').map(entry => [entry.path, entry.sha]));
  const nodes = new Map(atlas.nodes.map(node => [node.id, node]));
  const hasProof = id => nodes.has(id) && paths.has(fileFor(nodes.get(id)));
  const ready = id => nodes.get(id)?.kind === 'definition' || hasProof(id);
  // Each Creator proposal has its own issue and branch. The scope stays open.
  const proposing = proposalQueues.has(queue);
  const leases = proposing ? new Map() : activeLeases(base);
  const pending = proposing ? new Set() : pendingTasks(base);
  const answering = queue === 'search' || queue === 'calculate';
  const tasks = answering ? answerTasks(base, atlas, paths, queue, selected) : new Map();
  const byProblem = pairedQueues.has(queue);
  const parents = new Map((atlas.problems || []).map(problem => [problem.id, problem]));
  const children = atlas.subproblems || [];
  const candidates = byProblem
    ? [...parents.values(), ...children].filter(item => queue === 'mapmaker' || item.type !== 'information')
    : answering ? [] : atlas.nodes;
  if (byProblem) {
    const ids = new Set(parents.keys());
    for (const child of children) {
      requireThat(parents.has(child.problemId) && !ids.has(child.id), 'Invalid subproblem or parent ID.');
      ids.add(child.id);
    }
  }
  const verified = new Map();
  const report = !answering && !proposing && atlas.nodes.some(node => node.kind !== 'definition')
    ? await verificationReport(repo, sha) : undefined;
  if (queue === 'mapmaker' && candidates.length) {
    for (const node of atlas.nodes) {
      if (node.kind === 'definition' || !hasProof(node.id)) continue;
      if (!approved(report.checks[node.id])) continue;
      const hash = verifiedHash(node, fileFor(node), paths, report.results[node.id]);
      if (!hash) continue;
      verified.set(node.id, hash);
    }
  }
  const verificationKey = queue === 'mapmaker' ? sha256(JSON.stringify([...verified])) : undefined;
  for (const item of candidates) {
    if (selected && item.id !== selected) continue;
    const key = queue + '/' + item.id;
    if (byProblem) {
      requireThat(uuid.test(item.id) && paths.has('atlas.json'), 'Invalid problem or missing atlas.');
      const fileSha = paths.get('atlas.json');
      const fingerprint = sha256(JSON.stringify([queue, item.id, fileSha, verificationKey]));
      const subproblem = parents.has(item.id) ? undefined : item;
      const problem = subproblem ? parents.get(subproblem.problemId) : item;
      tasks.set(key, { key, queue, id: item.id, problem, subproblem, file: 'atlas.json', fileSha, fingerprint });
      continue;
    }

    const node = item;
    const taskType = node.taskType ?? 'standard';
    if (node.kind === 'definition' || (type && taskType !== type)) continue;
    const check = report.checks[node.id];
    if (!check) continue;
    const source = fileFor(node);
    const result = report.results[node.id];
    let details;
    if (queue === 'checkstatement' || queue === 'checkproof') {
      details = checkerTask({ node, queue, source, paths, check, result, user, selected });
    } else if (queue === 'prove') {
      const ownerProposal = check.proposerId === user.id && user.id === repo.owner.id && !check.statement;
      if (!ownerProposal && check.statement?.decision !== 'approve') continue;
      if (!node.statement.trim() || !node.dependencies.every(ready)) continue;
      if (hasProof(node.id) && check.proof?.decision !== 'revise' && result?.status !== 'failed') continue;
      details = { file: source, fileSha: paths.get(source), target: check.statementTarget };
      if (check.proof?.decision === 'revise') details.corrections = check.proof.note;
      if (result?.status === 'failed') details.diagnostics = result.message;
    } else if (approved(check) && hasProof(node.id)) {
      details = writingTask(base, queue, node, source, paths, result);
    }
    if (!details) continue;
    const fingerprint = sha256(JSON.stringify([queue, node, details]));
    tasks.set(key, { key, queue, node, taskType, fingerprint, ...details });
  }
  const available = [...tasks.values()].filter(task => !leases.has(task.key) && !pending.has(task.key));
  return { sha, atlas, verified, tasks, leases, pending, available, paths };
}

function leaseId(issue) {
  if (issue.pull_request || !issue.title.startsWith(leasePrefix)) return;
  const [queue, id] = issue.title.slice(leasePrefix.length).split(' ');
  if (Object.hasOwn(queues, queue) && uuid.test(id) && /^ProofAtlas reservation\r?\n/.test(issue.body)) {
    return queue + '/' + id;
  }
}

function expiry(issue) {
  return Date.parse(issue.created_at) + ttl;
}

function activeLeases(base) {
  const leases = new Map();
  for (const issue of pages(base + '/issues')) {
    const key = leaseId(issue);
    if (!key) continue;
    const id = proposalQueues.has(key.split('/')[0]) ? key + '/' + issue.number : key;
    if (expiry(issue) > Date.now() && (!leases.has(id) || issue.number < leases.get(id).number)) {
      leases.set(id, issue);
    }
  }
  return leases;
}

function activeProposal(issue, task, user) {
  return issue.state === 'open' && expiry(issue) > Date.now() &&
    issue.user?.id === user.id && leaseId(issue) === task.key &&
    issue.body.split(/\r?\n/).includes('Target: ' + task.fingerprint);
}

// GitHub can acknowledge a new issue before it appears in the list. Retry
// only the read. A missing entry or a later issue cannot establish priority.
async function confirmExclusiveLease(base, key, issue) {
  let earlier;
  for (const delay of [0, 500, 1000, 2000, 4000, 8000]) {
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    const winner = activeLeases(base).get(key);
    if (winner?.number === issue.number) return;
    if (winner && winner.number < issue.number) {
      earlier = winner.number;
      break;
    }
  }
  api(base + '/issues/' + issue.number, 'PATCH', { state: 'closed' });
  if (earlier) throw new Error('Task unavailable. An earlier reservation #' + earlier + ' has priority.');
  throw new Error('Could not confirm reservation #' + issue.number + ' in the GitHub issues list. It was closed. Try again later.');
}

function receipt(issue) {
  const [queue, id] = leaseId(issue).split('/');
  return { issue: issue.number, url: issue.html_url, queue, id, expires: new Date(expiry(issue)).toISOString() };
}

// Bind each new assignment to the reservation rather than a local cache.
// A later lease for the same scope gets a fresh ID without overwriting old work.
function designTask(task, issue, paths) {
  const digest = sha256(JSON.stringify([task.key, task.fingerprint, issue.number]));
  const id = [digest.slice(0, 8), digest.slice(8, 12), '8' + digest.slice(13, 16),
    'a' + digest.slice(17, 20), digest.slice(20, 32)].join('-');
  const file = 'assignments/' + id + '.json';
  requireThat(!paths.has(file) && !paths.has('answers/' + id + '.md'), 'This assignment is already published.');
  return {
    ...task, file, fileSha: undefined, proofFile: task.file, proofSha: task.fileSha,
    template: { id, scopeId: task.id, queue: 'search', title: '', statement: '' },
    guidance: 'Write exactly one task. Save the completed search or calculate template at the returned file path, or append one Prove lemma or subproof to atlas.json instead. Keep the assigned scope.',
  };
}

function requireAgent(queue, model) {
  if (!pairedQueues.has(queue)) return;
  requireThat(nonempty(pairTicket) && nonempty(model) && !/^human$/i.test(model),
    'Use a paired AI agent for this role. Start with node scripts/connect.mjs start --queue ' + queue + ' --model MODEL.');
}

function destinationFolder(file) {
  const folder = file.split('/')[0];
  mkdirSync(folder, { recursive: true });
  requireThat(lstatSync(folder).isDirectory(), 'Expected a regular destination directory.');
  if (file !== folder && existsSync(file)) requireThat(lstatSync(file).isFile(), 'Invalid local destination.');
}

async function claim(session, board, id, model) {
  requireThat(session.repo.has_issues, 'Enable GitHub Issues to reserve work.');
  const task = board.available[0];
  if (!task) {
    requireThat(!id, 'This task is unavailable. Run tasks for the current queue.');
    return { available: 0 };
  }
  requireThat(/^[a-zA-Z0-9._:/-]{1,100}$/.test(model || ''), 'Supply --model MODEL_ID.');
  const { queue, node, problem, file, key, fingerprint } = task;
  requireAgent(queue, model);
  await verifyMapSession(pairTicket, session.user, queue, task.id, model);
  if (problem) {
    publishedSource(file, task.fileSha);
    if (queue === 'design') destinationFolder('assignments');
  } else {
    destinationFolder(file);
  }
  if (queue === 'librarian') publishedSource(task.draft, task.draftSha);
  const assignment = queue === 'design' ? 'File: one scoped assignment or atlas.json' : 'File: ' + file;
  const issue = api(session.base + '/issues', 'POST', {
    title: leasePrefix + queue + ' ' + (task.id || node.id),
    body: ['ProofAtlas reservation', 'Model: ' + model, 'Target: ' + fingerprint,
      assignment, 'Expires two hours after creation.'].join('\n'),
  });
  if (!proposalQueues.has(queue)) await confirmExclusiveLease(session.base, key, issue);
  const verifiedIds = queue === 'mapmaker' ? [...board.verified.keys()] : undefined;
  const reserved = queue === 'design' ? designTask(task, issue, board.paths) : task;
  return { ...reserved, ...receipt(issue), verifiedIds };
}

function validateAdditions(atlas, proposal, { problem, subproblem }) {
  const problemId = problem.id;
  requireThat(Array.isArray(proposal.nodes) && Array.isArray(proposal.categories), 'Expected nodes and categories.');
  const original = {
    ...proposal,
    nodes: proposal.nodes.slice(0, atlas.nodes.length),
    categories: proposal.categories.slice(0, atlas.categories.length),
  };
  requireThat(isDeepStrictEqual(original, atlas), 'Preserve every existing node, category, problem and top-level field.');
  const additions = proposal.nodes.slice(atlas.nodes.length);
  requireThat(additions.length > 0, 'Append at least one new lemma or subproof.');
  const ids = new Set([...atlas.categories, ...atlas.problems, ...(atlas.subproblems || []), ...atlas.nodes].map(item => item.id));
  const names = new Set(atlas.categories.map(item => item.name.trim().toLowerCase()));
  const categories = new Set(atlas.categories.map(item => item.id));
  for (const category of proposal.categories.slice(atlas.categories.length)) {
    requireThat(uuid.test(category.id) && !ids.has(category.id) && nonempty(category.name), 'Invalid new category.');
    requireThat(Object.keys(category).length === 2, 'Use only id and name for a new category.');
    const name = category.name.trim().toLowerCase();
    requireThat(!names.has(name), 'Reuse the existing category ' + category.name + '.');
    requireThat(additions.some(node => node.categoryId === category.id), 'Remove unused new categories.');
    ids.add(category.id);
    names.add(name);
    categories.add(category.id);
  }
  const statements = new Set(atlas.nodes.filter(node => node.problemIds?.includes(problemId))
    .map(node => node.statement.trim().replace(/\s+/g, ' ')));
  const fields = ['id','title','categoryId','kind','engine','taskType','dependencies','problemIds','subproblemIds','statement','x','y','english'];
  for (const node of additions) {
    requireThat(uuid.test(node.id) && !ids.has(node.id), 'Use a fresh UUID for each new node.');
    ids.add(node.id);
    requireThat(Object.keys(node).every(key => fields.includes(key)) && (node.english ?? '') === '',
      'Only add map fields. English drafts have their own queue.');
    requireThat(taskTypes.includes(node.taskType), 'Each added node needs taskType computational, standard or research.');
    requireThat(['lemma', 'subproof'].includes(node.kind) && ['lean', 'endash'].includes(node.engine)
      && nonempty(node.title) && nonempty(node.statement) && categories.has(node.categoryId)
      && Number.isFinite(node.x) && Number.isFinite(node.y), 'Invalid new lemma or subproof.');
    requireThat(isDeepStrictEqual(node.problemIds, [problemId]), 'Link all additions to the reserved parent problem only.');
    const children = node.subproblemIds === undefined ? [] : node.subproblemIds;
    requireThat(isDeepStrictEqual(children, subproblem ? [subproblem.id] : []),
      'Use only the reserved subproblem ID, or an empty array for a parent task.');
    const statement = node.statement.trim().replace(/\s+/g, ' ');
    requireThat(!statements.has(statement), 'This statement already exists in the problem.');
    statements.add(statement);
  }

  validateDependencies(proposal.nodes);
}

function validateDependencies(nodes) {
  const remaining = new Map();
  const dependents = new Map(nodes.map(node => [node.id, []]));
  const ready = [];
  for (const node of nodes) {
    const deps = node.dependencies;
    requireThat(Array.isArray(deps) && new Set(deps).size === deps.length, 'Use distinct dependency IDs.');
    remaining.set(node.id, deps.length);
    if (!deps.length) ready.push(node.id);
    for (const id of deps) {
      requireThat(dependents.has(id), 'Missing dependency ' + id);
      dependents.get(id).push(node.id);
    }
  }
  for (const id of ready) {
    for (const next of dependents.get(id)) {
      remaining.set(next, remaining.get(next) - 1);
      if (remaining.get(next) === 0) ready.push(next);
    }
  }
  requireThat(ready.length === nodes.length, 'Circular dependency in the proposed map.');
}

// A top-level reservation can add new circles. IDs and existing memberships
// are checked separately so a circle cannot migrate to a different parent.
function validateCircle(group, previous, child, knownIds, parentIds, canEdit) {
  const { id, name, x, y, radius, statement, type = 'proof' } = group;
  requireThat(typeof id === 'string' && uuid.test(id) && nonempty(name)
    && (statement === undefined || typeof statement === 'string')
    && ['proof', 'information'].includes(type)
    && Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(radius) && radius > 0,
    'Circles need a UUID, name, finite x and y, and a positive radius.');
  if (child) requireThat(parentIds.has(group.problemId), 'Subcircles require one proof problem as parent.');
  if (!previous) {
    requireThat(canEdit && !knownIds.has(id), 'Use a fresh circle ID and stay in the reserved scope.');
    const fields = ['id', 'type', 'name', 'x', 'y', 'radius', 'statement'];
    if (child) fields.push('problemId');
    if (type === 'information') fields.push('entries');
    else if (!child) fields.push('goalId', 'positions');
    requireThat(Object.keys(group).every(key => fields.includes(key)), 'Unexpected circle field.');
    knownIds.add(id);
  }
  if (type === 'information') {
    const entries = group.entries === undefined ? [] : group.entries;
    const existing = previous?.entries || [];
    requireThat(Array.isArray(entries) && isDeepStrictEqual(existing, entries.slice(0, existing.length)),
      'Preserve existing information entries.');
    for (const entry of entries.slice(existing.length)) {
      requireThat(['article','note','data'].includes(entry?.kind) && nonempty(entry.title)
        && typeof entry.text === 'string' && (nonempty(entry.text) || nonempty(entry.url))
        && (entry.url === undefined || entry.url === '' ||
          (typeof entry.url === 'string' && /^https?:\/\//i.test(entry.url) && URL.canParse(entry.url)))
        && Object.keys(entry).every(key => ['kind','title','text','url'].includes(key)),
        'Append notes, articles or data with a title, text and optional HTTP(S) URL.');
    }
  }
}

function validateMap({ atlas, verified }, proposal, task) {
  const { nodes, problems, subproblems = [], ...fixed } = proposal;
  const { nodes: oldNodes, problems: oldProblems, subproblems: oldChildren = [], ...original } = atlas;
  requireThat(Array.isArray(nodes) && nodes.length === oldNodes.length
    && Array.isArray(problems) && problems.length >= oldProblems.length
    && Array.isArray(subproblems) && subproblems.length >= oldChildren.length,
    'Keep every existing node, problem and subproblem.');
  requireThat(isDeepStrictEqual(fixed, original), 'Keep all categories and top-level fields intact.');

  const knownIds = new Set([...oldProblems, ...oldChildren, ...oldNodes, ...atlas.categories].map(item => item.id));
  const groups = new Set(problems.filter(item => item.type !== 'information').map(item => item.id));
  const parents = new Map(subproblems.filter(child => child.type !== 'information').map(child => [child.id, child.problemId]));
  const childId = task.subproblem?.id;
  const ownParents = new Set([task.problem.id, ...problems.slice(oldProblems.length).map(item => item.id)]);
  let changed = problems.length > oldProblems.length || subproblems.length > oldChildren.length;
  function checkPosition(before, after, fields) {
    const original = { ...after };
    for (const field of fields) {
      if (Object.hasOwn(before, field)) original[field] = before[field];
      else delete original[field];
    }
    requireThat(isDeepStrictEqual(before, original), 'Preserve IDs, text, order and all fixed fields.');
    requireThat(Number.isFinite(after.x) && Number.isFinite(after.y), 'Use finite map coordinates.');
    if (!isDeepStrictEqual(before, after)) changed = true;
  }

  const byId = new Map(nodes.map(node => [node.id, node]));
  const oldById = new Map(oldNodes.map(node => [node.id, node]));
  for (const [index, problem] of problems.entries()) {
    const prior = oldProblems[index];
    const own = !childId && ownParents.has(problem.id);
    validateCircle(problem, prior, false, knownIds, groups, own);
    if (prior) {
      const fields = childId ? [] : ['x', 'y'];
      if (problem.type !== 'information') fields.push('positions');
      if (own) {
        fields.push('radius');
        if (problem.type === 'information') fields.push('entries');
        else if (!prior.goalId) fields.push('goalId');
      }
      checkPosition(prior, problem, fields);
    }
    const positions = problem.positions === undefined ? {} : problem.positions;
    requireThat(positions && typeof positions === 'object' && !Array.isArray(positions),
      'Use an object of local positions keyed by member node ID.');
    const previous = prior?.positions || {};
    for (const id of new Set([...Object.keys(previous), ...Object.keys(positions)])) {
      const current = positions[id];
      if (Object.hasOwn(positions, id)) {
        requireThat(byId.get(id)?.problemIds?.includes(problem.id) && current
          && Number.isFinite(current.x) && Number.isFinite(current.y) && Object.keys(current).length === 2,
          'Each local position needs a member node and finite x and y. Remove stale coordinates after moving a node.');
      }
      if (isDeepStrictEqual(previous[id], current)) continue;
      requireThat(verified.has(id), 'Only verified nodes can have their local position changed.');
      if (childId) {
        requireThat(oldById.get(id)?.subproblemIds?.includes(childId) || byId.get(id)?.subproblemIds?.includes(childId),
          'Only edit local positions for members of the reserved subproblem.');
      }
      changed = true;
    }
  }
  for (const [index, child] of subproblems.entries()) {
    const previous = oldChildren[index];
    const inScope = childId ? previous?.id === childId : ownParents.has(child.problemId);
    validateCircle(child, previous, true, knownIds, groups, inScope);
    if (!previous) continue;
    if (inScope) {
      const fields = ['x', 'y', 'radius'];
      if (child.type === 'information') fields.push('entries');
      checkPosition(previous, child, fields);
    } else requireThat(isDeepStrictEqual(previous, child), 'Keep unrelated subproblems intact.');
  }
  for (const [index, node] of nodes.entries()) {
    const before = atlas.nodes[index];
    if (isDeepStrictEqual(node, before)) continue;
    requireThat(verified.has(before.id), 'Only verified nodes can be changed.');
    checkPosition(before, node, ['x', 'y', 'dependencies', 'problemIds', 'subproblemIds']);
    const ids = node.problemIds === undefined ? [] : node.problemIds;
    requireThat(Array.isArray(ids) && ids.every(id => groups.has(id)) && new Set(ids).size === ids.length,
      'Use distinct, existing problem IDs.');
    const children = node.subproblemIds === undefined ? [] : node.subproblemIds;
    requireThat(Array.isArray(children) && new Set(children).size === children.length
      && children.every(id => parents.has(id) && ids.includes(parents.get(id))),
      'Each subproblem needs its parent in problemIds. Use existing, distinct subproblem IDs.');
    if (childId) {
      requireThat(before.subproblemIds?.includes(childId) || children.includes(childId),
        'Only edit verified nodes linked to the reserved subproblem or joining it.');
    }
    for (const field of ['dependencies', 'problemIds', 'subproblemIds']) {
      const current = node[field] === undefined ? [] : node[field];
      requireThat(Array.isArray(current), 'Expected an array for ' + field);
      if (!isDeepStrictEqual(new Set(before[field]), new Set(current))) changed = true;
    }
  }
  for (const problem of problems) {
    if (problem.goalId === undefined) continue;
    const goal = byId.get(problem.goalId);
    requireThat(goal && goal.kind !== 'definition' && goal.problemIds?.includes(problem.id),
      'The main goal must remain linked to its problem.');
  }
  validateDependencies(nodes);
  requireThat(changed, 'Add a circle or entry, set a goal, or adjust the layout or verified links.');
}

function submissionTask(task, issue, board) {
  if (task.queue !== 'design') return task;
  const design = designTask(task, issue, board.paths);
  if (!existsSync(design.file)) return task;
  // A Design lease authorizes exactly one contribution, never both files.
  publishedSource(task.file, task.fileSha);
  return design;
}

function checkedFile(task, board) {
  const path = task.file;
  const source = localFile(path);
  if (task.assignment) {
    validateAnswer(new TextDecoder('utf-8', { fatal: true }).decode(source), task.assignment);
    return source;
  }
  if (task.queue === 'design' && path !== 'atlas.json') {
    const assignment = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(source));
    validateAssignment(assignment, board.atlas, task.template.id);
    requireThat(assignment.scopeId === task.id, 'Use the exact reserved scope ID.');
    return source;
  }
  if (task.queue === 'checkstatement' || task.queue === 'checkproof') {
    const review = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(source));
    requireThat(review?.target === task.template.target && Object.keys(review).length === 3
      && ['approve', 'revise'].includes(review.decision) && nonempty(review.note),
      'Use exactly the reserved target, decision approve or revise, and a nonempty explanatory note.');
    return source;
  }
  if (task.queue === 'mapmaker') {
    validateMap(board, JSON.parse(source.toString('utf8')), task);
    return source;
  }
  if (task.queue === 'creator' || task.queue === 'design') {
    const proposal = JSON.parse(source.toString('utf8'));
    validateAdditions(board.atlas, proposal, task);
    if (task.queue === 'design') {
      requireThat(proposal.nodes.length === board.atlas.nodes.length + 1, 'Design exactly one new proof task.');
    }
    return source;
  }
  if (task.queue === 'librarian') {
    const review = JSON.parse(source.toString('utf8'));
    requireThat(validReview(review, task) && Object.keys(review).length === 4,
      'Use both exact hashes, a nonempty category and the reviewed English proof.');
    return source;
  }
  if (task.queue === 'english') {
    const [header, ...body] = source.toString('utf8').split(/\r?\n/);
    requireThat(header === task.firstLine, 'Use the exact firstLine from your reservation.');
    requireThat(body.join('\n').trim(), 'Write the English proof below the source hash.');
    return source;
  }
  const env = { ...process.env };
  for (const key of ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN']) delete env[key];
  const check = spawnSync(process.execPath, ['scripts/verify.mjs', path], { env, stdio: 'inherit' });
  if (check.error) throw check.error;
  requireThat(check.status === 0, 'Local verification failed.');
  requireThat(source.equals(localFile(path)), 'Source changed during verification. Check again.');
  return source;
}

function destination({ repo, base, user }) {
  if (repo.permissions?.push) return repo;
  const fork = api(base + '/forks', 'POST', { default_branch_only: true });
  requireThat(fork.owner.id === user.id && fork.fork, 'Could not identify your fork.');
  return fork;
}

async function checkSubmission(session, board, issue, task) {
  const source = checkedFile(task, board);
  let attestation;
  if (task.file === 'atlas.json') {
    const content = source.toString('utf8');
    requireThat(Buffer.from(content).equals(source), 'Use valid UTF-8 in atlas.json.');
    attestation = await mapAttestation({
      ticket: pairTicket, userId: session.user.id, login: session.user.login,
      queue: task.queue, id: task.id, issue: issue.number, content,
    });
    requireThat(nonempty(attestation), 'Map approval could not be verified.');
  }
  requireThat(api('user').id === session.user.id, 'GitHub identity changed during the check.');
  return { source, attestation };
}

async function submit(session, board, issue, task, existing, branch) {
  const { file: path, node, problem, subproblem, assignment } = task;
  const { source, attestation } = await checkSubmission(session, board, issue, task);
  const title = queues[task.queue].title + ': ';
  const target = subproblem || problem || assignment || node;
  requireThat(branchTip(session) === board.sha, 'Upstream changed during checking. Retry with the latest files.');
  const dest = destination(session);
  const remote = 'repos/' + dest.full_name;
  const ref = 'refs/heads/' + branch;
  const head = dest.owner.login + ':' + branch;
  const previous = api(remote + '/git/matching-refs/heads/' + branch).find(item => item.ref === ref);
  let fileSha = task.fileSha;
  if (!previous) {
    api(remote + '/git/refs', 'POST', { ref, sha: board.sha });
  } else if (previous.object.sha !== board.sha) {
    const comparison = api(remote + '/compare/' + board.sha + '...' + previous.object.sha);
    requireThat(comparison.files?.every(file => file.filename === path), 'Existing branch has unrelated changes.');
    fileSha = comparison.files[0]?.sha;
  }
  const blob = gitBlob(source);
  if (blob !== fileSha) {
    api(remote + '/contents/' + path, 'PUT', {
      branch, message: title + target.id, content: source.toString('base64'), sha: fileSha,
    });
  }
  if (!existing) {
    if (proposalQueues.has(task.queue)) {
      const current = api(session.base + '/issues/' + issue.number);
      requireThat(activeProposal(current, task, session.user) && current.body === issue.body,
        'This proposal reservation changed or is no longer active.');
    } else {
      requireThat(!pendingTasks(session.base).has(task.key), 'Another submission is pending review.');
      requireThat(activeLeases(session.base).get(task.key)?.number === issue.number,
        'This reservation is no longer active.');
    }
    requireThat(branchTip(session) === board.sha, 'Upstream changed. Refresh the task before opening a PR.');
  }
  const description = assignment ? 'Assignment: ' + assignment.id + '\n\nScope: ' + assignment.scopeId
    : problem ? 'Problem: ' + problem.id : 'Node: ' + node.id + '\n\nEngine: ' + node.engine;
  const scope = subproblem ? description + '\n\nSubproblem: ' + subproblem.id : description;
  const body = ['Closes #' + issue.number, scope, attestation].filter(Boolean).join('\n\n');
  const pr = existing || api(session.base + '/pulls', 'POST', {
    title: (title + (problem ? target.name : target.title)).slice(0, 180), head, base: session.repo.default_branch, body,
  });
  // An attestation is tied to the exact submitted bytes, including revisions.
  if (existing && attestation && existing.body !== body) {
    api(session.base + '/pulls/' + existing.number, 'PATCH', { body });
  }
  return { url: pr.html_url, number: pr.number, branch };
}

export async function run(argv = process.argv.slice(2)) {
  const { values, positionals: [command, arg, ...extra] } = parseArgs({
    args: argv,
    options: {
      model: { type: 'string' }, queue: { type: 'string', default: 'prove' },
      type: { type: 'string' },
    },
    allowPositionals: true,
  });
  const commands = ['attach', 'tasks', 'next', 'check', 'submit', 'status', 'release'];
  requireThat(commands.includes(command) && !extra.length,
    'Usage: node scripts/agent.mjs attach | tasks | next [ID] --model MODEL | check N | submit N | status [N] | release N');
  requireThat(Object.hasOwn(queues, values.queue), 'Choose --queue from ' + Object.keys(queues).join(', ') + '.');
  if (values.type !== undefined) {
    requireThat(['tasks', 'next'].includes(command) && ['prove', 'checkstatement', 'checkproof'].includes(values.queue),
      'Use --type with tasks or next for prove, checkstatement or checkproof.');
    requireThat(taskTypes.includes(values.type), 'Use --type computational, standard or research.');
  }
  if (command === 'next') requireAgent(values.queue, values.model);
  const session = connect();
  const { repo, user, base } = session;
  if (command === 'attach') {
    return { repository: repo.full_name, login: user.login, canPush: repo.permissions?.push, issues: repo.has_issues };
  }
  if (command === 'tasks') return (await readBoard(session, values.queue, undefined, values.type)).available;
  if (command === 'next') return claim(session, await readBoard(session, values.queue, arg, values.type), arg, values.model);
  if (command === 'status' && !arg) {
    return [...activeLeases(base).values()].filter(issue => issue.user.id === user.id).map(receipt);
  }
  requireThat(/^[1-9]\d*$/.test(arg || ''), 'Supply a reservation issue number.');
  const issuePath = base + '/issues/' + arg;
  const issue = api(issuePath);
  const key = leaseId(issue);
  requireThat(key && issue.user.id === user.id, 'Expected a valid ProofAtlas reservation for your account.');
  if (command === 'release') {
    if (issue.state === 'open') api(issuePath, 'PATCH', { state: 'closed' });
    return { released: issue.number };
  }
  const branch = 'proofatlas/' + key + '-' + issue.number;
  const owner = repo.permissions?.push ? repo.owner.login : user.login;
  const prs = api(base + '/pulls?state=all&head=' + encodeURIComponent(owner + ':' + branch));
  const pr = prs.find(item => item.user.id === user.id);
  if (command === 'status') {
    const details = pr && gh(['pr', 'view', String(pr.number), '--repo', repo.full_name, '--json', 'url,state,statusCheckRollup']);
    return { ...receipt(issue), state: issue.state, expired: expiry(issue) <= Date.now(), pullRequest: details || null };
  }
  const [queue, id] = key.split('/');
  const model = issue.body.match(/^Model: ([a-z0-9._:/-]+)$/im)?.[1];
  requireAgent(queue, model);
  await verifyMapSession(pairTicket, user, queue, id, model);
  const board = await readBoard(session, queue, id);
  const reserved = board.tasks.get(key);
  requireThat(reserved && issue.body.split(/\r?\n/).includes('Target: ' + reserved.fingerprint),
    'Task changed or completed. Review the current queue before continuing.');
  const task = submissionTask(reserved, issue, board);
  const active = proposalQueues.has(queue) ? activeProposal(issue, task, user) : board.leases.get(key)?.number === issue.number;
  if (pairedQueues.has(queue)) requireThat(active, 'The paired reservation is no longer active.');
  if (command === 'check') {
    await checkSubmission(session, board, issue, task);
    return { queue, file: task.file, checked: queues[queue].check };
  }
  if (pr) {
    requireThat(pr.state === 'open', 'The existing pull request is closed.');
  } else {
    requireThat(active, 'Your reservation is inactive. Take a new lease.');
    requireThat(!board.pending.has(key), 'Another submission is pending review.');
  }
  return submit(session, board, issue, task, pr, branch);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.chdir(fileURLToPath(new URL('../', import.meta.url)));
  try {
    const result = await run();
    if (result !== undefined) console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
