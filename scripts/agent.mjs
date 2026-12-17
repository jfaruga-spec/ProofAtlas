#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

process.chdir(fileURLToPath(new URL('../', import.meta.url)));
const ttl = 2 * 60 * 60 * 1000;
const leasePrefix = 'ProofAtlas lease ';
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
  requireThat(lstatSync('proofs').isDirectory() && lstatSync(path).isFile(), 'Expected a regular file in proofs/.');
  return readFileSync(path);
}

function publishedSource(path, expectedBlob) {
  requireThat(existsSync(path), 'Missing ' + path + '. Update your clone first.');
  const source = localFile(path);
  if (gitBlob(source) === expectedBlob) return source;
  const lf = Buffer.from(source.toString('utf8').replace(/\r\n/g, '\n'));
  requireThat(gitBlob(lf) === expectedBlob, 'Local proof differs from GitHub. Update ' + path + ' first.');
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

function englishTask(base, node, source, paths, result) {
  if (result?.status !== 'verified' || result.engine !== node.engine) return;
  const bytes = publishedSource(source, paths.get(source));
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (result.sha256 !== sha256) return;

  const file = 'proofs/' + node.id + '.md';
  const firstLine = '<!-- source-sha256: ' + sha256 + ' -->';
  const fileSha = paths.get(file);
  if (fileSha) {
    // Read the published text independently of any local revisions under review.
    let text = existsSync(file) && localFile(file);
    if (!text || gitBlob(text) !== fileSha) {
      text = Buffer.from(api(base + '/git/blobs/' + fileSha).content, 'base64');
    }
    const [header, ...body] = text.toString('utf8').split(/\r?\n/);
    if (header === firstLine && body.join('\n').trim()) return;
  }
  return { file, source, firstLine, fileSha };
}

async function readBoard({ base, repo }, queue, selected) {
  const sha = api(base + '/git/ref/heads/' + repo.default_branch).object.sha;
  const atlas = gh(['api', '--hostname', 'github.com', base + '/contents/atlas.json?ref=' + sha,
    '-H', 'Accept: application/vnd.github.raw+json']);
  const tree = api(base + '/git/trees/' + sha + '?recursive=1');
  requireThat(!tree.truncated, 'Cannot safely list the full repository tree.');
  const paths = new Map(tree.tree.filter(entry => entry.type === 'blob').map(entry => [entry.path, entry.sha]));
  const nodes = new Map(atlas.nodes.map(node => [node.id, node]));
  const hasProof = id => nodes.has(id) && paths.has(fileFor(nodes.get(id)));
  const ready = id => nodes.get(id)?.kind === 'definition' || hasProof(id);
  const leases = activeLeases(base);
  const pending = new Set();
  for (const pr of pages(base + '/pulls')) {
    const branch = pr.head.ref.match(/^proofatlas\/((?:prove|english)\/[0-9a-f-]+)-\d+$/i);
    if (branch) pending.add(branch[1]);
  }

  let results;
  const tasks = new Map();
  for (const node of atlas.nodes) {
    if (node.kind === 'definition' || (selected && node.id !== selected)) continue;
    const source = fileFor(node);
    const key = queue + '/' + node.id;
    let details;
    if (queue === 'prove') {
      if (!node.statement.trim() || hasProof(node.id) || !node.dependencies.every(ready)) continue;
      details = { file: source };
    } else {
      if (!hasProof(node.id)) continue;
      results ??= await verifiedResults(repo);
      details = englishTask(base, node, source, paths, results[node.id]);
      if (!details) continue;
    }
    const target = [node.id, node.kind, node.engine, node.statement, node.dependencies, details.firstLine, details.fileSha];
    const fingerprint = createHash('sha256').update(JSON.stringify(target)).digest('hex');
    tasks.set(key, { key, queue, node, fingerprint, ...details });
  }
  const available = [...tasks.values()].filter(task => !leases.has(task.key) && !pending.has(task.key));
  return { sha, tasks, leases, pending, available };
}

function leaseId(issue) {
  if (issue.pull_request || !issue.title.startsWith(leasePrefix)) return;
  const [queue, id] = issue.title.slice(leasePrefix.length).split(' ');
  if (['prove', 'english'].includes(queue) && uuid.test(id) && /^ProofAtlas reservation\r?\n/.test(issue.body)) {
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
  const { queue, node, file, key, fingerprint } = task;
  mkdirSync('proofs', { recursive: true });
  requireThat(lstatSync('proofs').isDirectory(), 'Expected a proofs directory.');
  if (existsSync(file)) requireThat(lstatSync(file).isFile(), 'Invalid local destination.');
  const issue = api(session.base + '/issues', 'POST', {
    title: leasePrefix + queue + ' ' + node.id,
    body: ['ProofAtlas reservation', 'Model: ' + model, 'Target: ' + fingerprint,
      'File: ' + file, 'Expires two hours after creation.'].join('\n'),
  });
  const winner = activeLeases(session.base).get(key);
  if (winner?.number !== issue.number) {
    api(session.base + '/issues/' + issue.number, 'PATCH', { state: 'closed' });
    throw new Error('Reservation unavailable. Run tasks and select another proof.');
  }
  return { ...receipt(issue), ...task };
}

function checkedFile(task) {
  const path = task.file;
  const source = localFile(path);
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
  const { file: path, node } = task;
  const source = checkedFile(task);
  const title = task.queue === 'prove' ? 'Proof: ' : 'English proof: ';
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
      branch, message: title + node.id, content: source.toString('base64'), sha: fileSha,
    });
  }
  const pr = existing || api(session.base + '/pulls', 'POST', {
    title: (title + node.title).slice(0, 180), head, base: session.repo.default_branch,
    body: ['Closes #' + issue.number, 'Node: ' + node.id, 'Engine: ' + node.engine].join('\n\n'),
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
  requireThat(['prove', 'english'].includes(values.queue), 'Select --queue prove or --queue english.');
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
    checkedFile(task);
    return { queue, file: task.file, checked: queue === 'prove' ? 'formal source' : 'source hash and nonempty text' };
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
