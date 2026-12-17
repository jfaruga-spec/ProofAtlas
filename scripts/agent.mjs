#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';

process.chdir(fileURLToPath(new URL('../', import.meta.url)));
const ttl = 2 * 60 * 60 * 1000;
const leasePrefix = 'ProofAtlas lease ';
const queues = {
  prove: { title: 'Proof', check: 'formal source' },
  english: { title: 'English draft', check: 'source hash and nonempty text' },
  librarian: { title: 'Library review', check: 'source and draft hashes, category and reviewed text' },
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

function pages(path) {
  return gh(['api', '--hostname', 'github.com', path + '?state=open&per_page=100', '--paginate', '--slurp']).flat();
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

async function verifiedResults(repo) {
  const url = process.env.PROOFATLAS_VERIFICATION_URL
    || 'https://' + repo.owner.login + '.github.io/' + repo.name + '/verification.json';
  const response = await fetch(url, { signal: AbortSignal.timeout(20000), cache: 'no-store' });
  requireThat(response.ok, 'Cannot load ' + url + ' (HTTP ' + response.status + ').');
  const data = await response.json();
  requireThat(data.results && typeof data.results === 'object', 'Missing verification results.');
  return data.results;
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
    const branch = pr.head.ref.match(/^proofatlas\/([a-z]+\/[0-9a-f-]+)-\d+$/i);
    if (branch) pending.add(branch[1]);
  }
  return pending;
}

function branchTip({ base, repo }) {
  return api(base + '/git/ref/heads/' + repo.default_branch).object.sha;
}

async function readBoard({ base, repo }, queue, selected) {
  const sha = branchTip({ base, repo });
  const atlas = gh(['api', '--hostname', 'github.com', base + '/contents/atlas.json?ref=' + sha,
    '-H', 'Accept: application/vnd.github.raw+json']);
  const tree = api(base + '/git/trees/' + sha + '?recursive=1');
  requireThat(!tree.truncated, 'Cannot safely list the full repository tree.');
  const paths = new Map(tree.tree.filter(entry => entry.type === 'blob').map(entry => [entry.path, entry.sha]));
  const nodes = new Map(atlas.nodes.map(node => [node.id, node]));
  const hasProof = id => nodes.has(id) && paths.has(fileFor(nodes.get(id)));
  const ready = id => nodes.get(id)?.kind === 'definition' || hasProof(id);
  const leases = activeLeases(base);
  const pending = pendingTasks(base);
  const tasks = new Map();
  const byProblem = queue === 'creator' || queue === 'mapmaker';
  const candidates = byProblem ? atlas.problems || [] : atlas.nodes;
  const verified = new Map();
  const eligible = new Set();
  let results;
  if (queue === 'mapmaker' && candidates.length) {
    for (const node of atlas.nodes) {
      if (node.kind === 'definition' || !hasProof(node.id)) continue;
      results ??= await verifiedResults(repo);
      const hash = verifiedHash(node, fileFor(node), paths, results[node.id]);
      if (!hash) continue;
      verified.set(node.id, hash);
      const groups = node.problemIds?.length ? node.problemIds : [candidates[0].id];
      for (const id of groups) eligible.add(id);
    }
  }
  const verificationKey = queue === 'mapmaker' ? sha256(JSON.stringify([...verified])) : undefined;
  for (const item of candidates) {
    if (selected && item.id !== selected) continue;
    const key = queue + '/' + item.id;
    if (byProblem) {
      if (queue === 'mapmaker' && !eligible.has(item.id)) continue;
      requireThat(uuid.test(item.id) && paths.has('atlas.json'), 'Invalid problem or missing atlas.');
      const fileSha = paths.get('atlas.json');
      const fingerprint = sha256(JSON.stringify([queue, item.id, fileSha, verificationKey]));
      tasks.set(key, { key, queue, problem: item, file: 'atlas.json', fileSha, fingerprint });
      continue;
    }

    const node = item;
    if (node.kind === 'definition') continue;
    const source = fileFor(node);
    let details;
    if (queue === 'prove') {
      if (!node.statement.trim() || hasProof(node.id) || !node.dependencies.every(ready)) continue;
      details = { file: source };
    } else {
      if (!hasProof(node.id)) continue;
      results ??= await verifiedResults(repo);
      details = writingTask(base, queue, node, source, paths, results[node.id]);
      if (!details) continue;
    }
    const fingerprint = sha256(JSON.stringify([queue, node, details]));
    tasks.set(key, { key, queue, node, fingerprint, ...details });
  }
  const available = [...tasks.values()].filter(task => !leases.has(task.key) && !pending.has(task.key));
  return { sha, atlas, verified, tasks, leases, pending, available };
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
    const id = leaseId(issue);
    if (id && expiry(issue) > Date.now() && (!leases.has(id) || issue.number < leases.get(id).number)) {
      leases.set(id, issue);
    }
  }
  return leases;
}

function receipt(issue) {
  const [queue, id] = leaseId(issue).split('/');
  return { issue: issue.number, url: issue.html_url, queue, id, expires: new Date(expiry(issue)).toISOString() };
}

function claim(session, board, id, model) {
  requireThat(session.repo.has_issues, 'Enable GitHub Issues to reserve work.');
  const task = board.available[0];
  if (!task) {
    requireThat(!id, 'This task is unavailable. Run tasks for the current queue.');
    return { available: 0 };
  }
  requireThat(/^[a-zA-Z0-9._:/-]{1,100}$/.test(model || ''), 'Supply --model MODEL_ID.');
  const { queue, node, problem, file, key, fingerprint } = task;
  if (problem) {
    publishedSource(file, task.fileSha);
  } else {
    const folder = file.split('/')[0];
    mkdirSync(folder, { recursive: true });
    requireThat(lstatSync(folder).isDirectory(), 'Expected a regular destination directory.');
    if (existsSync(file)) requireThat(lstatSync(file).isFile(), 'Invalid local destination.');
  }
  if (queue === 'librarian') publishedSource(task.draft, task.draftSha);
  const issue = api(session.base + '/issues', 'POST', {
    title: leasePrefix + queue + ' ' + (problem || node).id,
    body: ['ProofAtlas reservation', 'Model: ' + model, 'Target: ' + fingerprint,
      'File: ' + file, 'Expires two hours after creation.'].join('\n'),
  });
  const winner = activeLeases(session.base).get(key);
  if (winner?.number !== issue.number) {
    api(session.base + '/issues/' + issue.number, 'PATCH', { state: 'closed' });
    throw new Error('Reservation unavailable. Run tasks and select another proof.');
  }
  const verifiedIds = queue === 'mapmaker' ? [...board.verified.keys()] : undefined;
  return { ...receipt(issue), ...task, verifiedIds };
}

function validateAdditions(atlas, proposal, problemId) {
  requireThat(Array.isArray(proposal.nodes) && Array.isArray(proposal.categories), 'Expected nodes and categories.');
  const original = {
    ...proposal,
    nodes: proposal.nodes.slice(0, atlas.nodes.length),
    categories: proposal.categories.slice(0, atlas.categories.length),
  };
  requireThat(isDeepStrictEqual(original, atlas), 'Preserve every existing node, category, problem and top-level field.');
  const additions = proposal.nodes.slice(atlas.nodes.length);
  requireThat(additions.length > 0, 'Append at least one new lemma or subproof.');
  const ids = new Set([...atlas.categories, ...atlas.problems, ...atlas.nodes].map(item => item.id));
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
  const fields = ['id','title','categoryId','kind','engine','dependencies','problemIds','statement','x','y','english'];
  for (const node of additions) {
    requireThat(uuid.test(node.id) && !ids.has(node.id), 'Use a fresh UUID for each new node.');
    ids.add(node.id);
    requireThat(Object.keys(node).every(key => fields.includes(key)) && (node.english ?? '') === '',
      'Only add map fields. English drafts have their own queue.');
    requireThat(['lemma', 'subproof'].includes(node.kind) && ['lean', 'endash'].includes(node.engine)
      && nonempty(node.title) && nonempty(node.statement) && categories.has(node.categoryId)
      && Number.isFinite(node.x) && Number.isFinite(node.y), 'Invalid new lemma or subproof.');
    requireThat(isDeepStrictEqual(node.problemIds, [problemId]), 'Link all additions to the reserved problem only.');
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

function validateMap({ atlas, verified }, proposal) {
  const { nodes, problems } = proposal;
  requireThat(nodes?.length === atlas.nodes.length && problems?.length === atlas.problems.length
    && Array.isArray(nodes) && Array.isArray(problems), 'Keep every existing node and problem.');
  requireThat(isDeepStrictEqual({ ...proposal, nodes: atlas.nodes, problems: atlas.problems }, atlas),
    'Keep all categories and top-level fields intact.');

  const groups = new Set(atlas.problems.map(item => item.id));
  let changed = false;
  function checkPosition(before, after, fields) {
    const original = { ...after };
    for (const field of fields) {
      if (Object.hasOwn(before, field)) original[field] = before[field];
      else delete original[field];
    }
    requireThat(isDeepStrictEqual(before, original), 'Preserve IDs, text, order and all fixed fields.');
    requireThat(Number.isFinite(after.x) && Number.isFinite(after.y), 'Use finite map coordinates.');
    if (before.x !== after.x || before.y !== after.y) changed = true;
  }

  for (const [index, problem] of problems.entries()) {
    checkPosition(atlas.problems[index], problem, ['x', 'y']);
  }
  for (const [index, node] of nodes.entries()) {
    const before = atlas.nodes[index];
    if (isDeepStrictEqual(node, before)) continue;
    requireThat(verified.has(before.id), 'Only verified nodes can be changed.');
    checkPosition(before, node, ['x', 'y', 'dependencies', 'problemIds']);
    const ids = node.problemIds === undefined ? [] : node.problemIds;
    requireThat(Array.isArray(ids) && ids.every(id => groups.has(id)) && new Set(ids).size === ids.length,
      'Use distinct, existing problem IDs.');
    for (const field of ['dependencies', 'problemIds']) {
      const current = node[field] === undefined ? [] : node[field];
      requireThat(Array.isArray(current), 'Expected an array for ' + field);
      if (!isDeepStrictEqual(new Set(before[field]), new Set(current))) changed = true;
    }
  }
  validateDependencies(nodes);
  requireThat(changed, 'Change a position, dependency or problem membership.');
}

function checkedFile(task, board) {
  const path = task.file;
  const source = localFile(path);
  if (task.queue === 'mapmaker') {
    validateMap(board, JSON.parse(source.toString('utf8')));
    return source;
  }
  if (task.queue === 'creator') {
    validateAdditions(board.atlas, JSON.parse(source.toString('utf8')), task.problem.id);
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

function submit(session, board, issue, task, existing, branch) {
  const { file: path, node, problem } = task;
  const source = checkedFile(task, board);
  const title = queues[task.queue].title + ': ';
  const target = problem || node;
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
    requireThat(!pendingTasks(session.base).has(task.key), 'Another submission is pending review.');
    requireThat(activeLeases(session.base).get(task.key)?.number === issue.number,
      'This reservation is no longer active.');
    requireThat(branchTip(session) === board.sha, 'Upstream changed. Refresh the task before opening a PR.');
  }
  const description = problem ? 'Problem: ' + problem.id : 'Node: ' + node.id + '\n\nEngine: ' + node.engine;
  const pr = existing || api(session.base + '/pulls', 'POST', {
    title: (title + (problem ? problem.name : node.title)).slice(0, 180), head, base: session.repo.default_branch,
    body: ['Closes #' + issue.number, description].join('\n\n'),
  });
  return { url: pr.html_url, number: pr.number, branch };
}

async function run() {
  const { values, positionals: [command, arg, ...extra] } = parseArgs({
    options: { model: { type: 'string' }, queue: { type: 'string', default: 'prove' } },
    allowPositionals: true,
  });
  const commands = ['attach', 'tasks', 'next', 'check', 'submit', 'status', 'release'];
  requireThat(commands.includes(command) && !extra.length,
    'Usage: node scripts/agent.mjs attach | tasks | next [ID] --model MODEL | check N | submit N | status [N] | release N');
  requireThat(Object.hasOwn(queues, values.queue), 'Select --queue prove, english, librarian, creator or mapmaker.');
  const session = connect();
  const { repo, user, base } = session;
  if (command === 'attach') {
    return { repository: repo.full_name, login: user.login, canPush: repo.permissions?.push, issues: repo.has_issues };
  }
  if (command === 'tasks') return (await readBoard(session, values.queue)).available;
  if (command === 'next') return claim(session, await readBoard(session, values.queue, arg), arg, values.model);
  if (command === 'status' && !arg) {
    return [...activeLeases(base).values()].filter(issue => issue.user.id === user.id).map(receipt);
  }
  requireThat(/^[1-9]\d*$/.test(arg || ''), 'Supply a reservation issue number.');
  const issuePath = base + '/issues/' + arg;
  const issue = api(issuePath);
  const key = leaseId(issue);
  requireThat(key && issue.user.id === user.id, 'Expected one of your ProofAtlas reservations.');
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
  const board = await readBoard(session, queue, id);
  const task = board.tasks.get(key);
  requireThat(task && issue.body.split(/\r?\n/).includes('Target: ' + task.fingerprint),
    'Task changed or completed. Review the current queue before continuing.');
  if (command === 'check') {
    checkedFile(task, board);
    return { queue, file: task.file, checked: queues[queue].check };
  }
  if (pr) {
    requireThat(pr.state === 'open', 'The existing pull request is closed.');
  } else {
    requireThat(board.leases.get(key)?.number === issue.number, 'Your reservation is inactive. Take a new lease.');
    requireThat(!board.pending.has(key), 'Another submission is pending review.');
  }
  return submit(session, board, issue, task, pr, branch);
}

try {
  const result = await run();
  if (result !== undefined) console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
