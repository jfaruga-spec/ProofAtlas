import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import childProcess from 'node:child_process';
import fs from 'node:fs';

const user = { id: 21, login: 'agent', type: 'User' };
const root = { id: randomUUID(), name: 'Root', x: 5, y: 1, radius: 300 };
const child = { ...root, id: randomUUID(), name: 'Part A', problemId: root.id };
const info = { ...root, id: randomUUID(), name: 'Notes', type: 'information', entries: [] };
const atlas = { nodes: [], categories: [], problems: [root, info], subproblems: [child] };
const blob = bytes => createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
const repo = { name: 'test', full_name: 'agent/test', has_issues: true,
  owner: user, permissions: { push: true }, default_branch: 'main' };

// Exercise the real CLI dispatch and reservation paths without a GitHub login,
// a filesystem checkout, real signatures or network requests.
async function fixture(t, { staleLists = false, visibleIssues = rows => rows } = {}) {
  const local = new Map(), files = new Map(), issues = [], prs = [], uploads = [];
  const save = (path, value) => local.set(path, Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)));
  const publish = (path, data) => {
    save(path, data);
    files.set(path, local.get(path));
  };
  publish('atlas.json', atlas);
  const old = process.env.PROOFATLAS_PAIR_TICKET;
  process.env.PROOFATLAS_PAIR_TICKET = 'test.ticket';
  const { run } = await import('../scripts/agent.mjs?paired-test=' + randomUUID());
  t.after(() => {
    if (old !== undefined) process.env.PROOFATLAS_PAIR_TICKET = old;
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  const api = (path, method, data) => {
    if (path === 'user') return user;
    if (path === 'repos/agent/test') return repo;
    const url = path.replace(/^repos\/agent\/test\//, '');
    if (url === 'git/ref/heads/main') return { object: { sha: 'head' } };
    if (url === 'contents/atlas.json?ref=head') return atlas;
    if (url === 'git/trees/head?recursive=1') {
      return { tree: [...files].map(([path, bytes]) => ({ path, sha: blob(bytes), type: 'blob' })) };
    }
    if (url.startsWith('git/matching-refs/heads/')) return [];
    if (url === 'git/refs') return {};
    if (url.startsWith('issues?')) return [staleLists ? [] : visibleIssues(issues.filter(i => i.state === 'open'))];
    if (url === 'issues' && method === 'POST') {
      const issue = { ...data, user, created_at: new Date().toISOString(), number: issues.length + 1, state: 'open' };
      issues.push(issue);
      return issue;
    }
    if (url.startsWith('issues/')) {
      const issue = issues[Number(url.split('/')[1])-1];
      return method === 'PATCH' ? Object.assign(issue, data) : issue;
    }
    if (url.startsWith('pulls?state=all&head=')) return prs.filter(pr => path.endsWith(encodeURIComponent(pr.head)));
    if (url.startsWith('pulls?')) return [prs.filter(p => p.state === 'open').map(p => ({
      head: { ref: p.head.split(':')[1] },
    }))];
    if (url.startsWith('contents/') && method === 'PUT') {
      uploads.push({ path: url.slice(9), content: Buffer.from(data.content, 'base64') });
      return {};
    }
    if (url === 'pulls' && method === 'POST') {
      const pr = { ...data, user, number: prs.length + 1, state: 'open' };
      prs.push(pr);
      return pr;
    }
    if (url.startsWith('pulls/') && method === 'PATCH') return Object.assign(prs[Number(url.split('/')[1])-1], data);
    throw Error('Unexpected GitHub request ' + method + ' ' + path);
  };
  t.mock.method(childProcess, 'spawnSync', (bin, args, opts) => {
    assert.equal(bin, 'gh');
    assert.equal(opts.env.PROOFATLAS_PAIR_TICKET, undefined);
    const result = args[0] === 'repo' ? { nameWithOwner: repo.full_name }
      : api(args[3], args[5], opts.input && JSON.parse(opts.input));
    return { status: 0, stdout: JSON.stringify(result), stderr: '' };
  });
  const directories = new Set(['.', 'assignments']);
  t.mock.method(fs, 'mkdirSync', path => directories.add(path));
  t.mock.method(fs, 'lstatSync', path => ({ isDirectory: () => directories.has(path), isFile: () => local.has(path) }));
  t.mock.method(fs, 'existsSync', path => local.has(path) || directories.has(path));
  t.mock.method(fs, 'readFileSync', path => local.get(path));
  syncBuiltinESMExports();
  let signed, paired;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const body = JSON.parse(init.body);
    if (url.endsWith('/verify-pair')) {
      assert.equal(body.ticket, 'test.ticket');
      return Response.json({request:paired,expiresAt:Date.now()+60000});
    }
    if (url.endsWith('/attest-map')) {
      assert.equal(body.ticket, 'test.ticket');
      const queue = issues[body.issue - 1].title.split(' ')[2];
      signed = { id: body.id, issue: body.issue, queue, digest: body.digest, userId: user.id, login: user.login };
      return Response.json({ attestation: 'test.' + body.digest });
    }
    assert.ok(url.endsWith('/verify-map'));
    return Response.json(signed);
  });
  const next = (queue, id) => {
    paired={queue,id,userId:user.id,login:user.login,model:'test-model'};
    return run(['next', id, '--queue', queue, '--model', 'test-model']);
  };
  const check = lease => run(['check', String(lease.issue)]);
  const submit = lease => run(['submit', String(lease.issue)]);
  return { run, next, check, submit, local, publish, save, prs, uploads, issues };
}

async function searchFixture(t, options) {
  const { next, publish, issues } = await fixture(t, options);
  const id = randomUUID();
  publish('assignments/' + id + '.json', {
    id, scopeId: root.id, queue: 'search', title: 'Search', statement: 'Find a reference.',
  });
  return { id, reserve: () => next('search', id), issues };
}

test('Search retries stale listings without creating a second reservation', async t => {
  let polls = 0;
  const { reserve, issues } = await searchFixture(t, {
    visibleIssues: rows => rows.length && ++polls === 1 ? [] : rows,
  });
  const lease = await reserve();
  assert.equal(lease.issue, 1);
  assert.equal(polls, 2);
  assert.deepEqual(issues.map(issue => issue.state), ['open']);
  await assert.rejects(reserve(), /unavailable/);
  assert.equal(issues.length, 1);
});

test('Search still gives priority to the earlier reservation after a delayed listing', async t => {
  let polls = 0;
  const { id, reserve, issues } = await searchFixture(t, {
    visibleIssues: rows => ++polls <= 2 ? [] : rows,
  });
  issues.push({ number: 1, title: 'ProofAtlas lease search ' + id, state: 'open',
    body: 'ProofAtlas reservation\n', user: { id: 33 }, created_at: new Date().toISOString() });
  await assert.rejects(reserve(), /earlier reservation/);
  assert.deepEqual(issues.map(issue => issue.state), ['open', 'closed']);
});

test('A missing listing times out without granting an exclusive Search lease', async t => {
  const { reserve, issues } = await searchFixture(t, { staleLists: true });
  t.mock.method(globalThis, 'setTimeout', callback => queueMicrotask(callback));
  await assert.rejects(reserve(), /confirm reservation/);
  assert.deepEqual(issues.map(issue => issue.state), ['closed']);
});

function pathProposal(title, subproblemIds = []) {
  const category = { id: randomUUID(), name: title };
  const lemma = { id: randomUUID(), title, statement: 'Lemma for ' + title, kind: 'lemma',
    categoryId: category.id, problemIds: [root.id], subproblemIds, taskType: 'standard',
    engine: 'lean', x: 0, y: 0, dependencies: [] };
  const step = { ...lemma, id: randomUUID(), title: title + ' step', statement: 'Use ' + title,
    kind: 'subproof', dependencies: [lemma.id] };
  return { ...atlas, categories: [category], nodes: [lemma, step] };
}

test('Explore paths reserves independent proposals for one problem during work and review', async t => {
  const { run, next, check, submit, save, prs, uploads, issues } = await fixture(t);
  const first = await next('creator', root.id);
  const second = await next('creator', root.id);
  assert.notEqual(first.issue, second.issue);
  assert.deepEqual((await run(['status'])).map(r => r.issue), [first.issue, second.issue]);
  save('atlas.json', pathProposal('First'));
  await check(first);
  await submit(first);
  save('atlas.json', atlas); // A fresh checkout while the first PR is open.
  const scopes = await run(['tasks', '--queue', 'creator']);
  assert.deepEqual(scopes.map(task => task.id), [root.id, child.id]);
  const third = await next('creator', root.id);
  save('atlas.json', pathProposal('Second'));
  await submit(second);
  assert.equal(new Set(prs.map(pr => pr.head)).size, 2);
  assert.deepEqual(uploads.map(upload => upload.path), ['atlas.json', 'atlas.json']);
  for (const [index, lease] of [first, second].entries()) {
    assert.ok(prs[index].body.includes('Closes #' + lease.issue));
    assert.match(prs[index].body, /ProofAtlas map signature: test\./);
  }
  await run(['release', String(first.issue)]);
  await assert.rejects(check(first), /no longer active/);
  save('atlas.json', pathProposal('Third'));
  await check(third);
  issues[third.issue - 1].created_at = '2000-01-01T00:00:00Z';
  await assert.rejects(submit(third), /no longer active/);
  assert.equal(uploads.length, 2);
});

test('Explore paths checks the selected subproblem and rejects stale maps even with parallel leases', async t => {
  const { next, check, submit, save, publish, uploads } = await fixture(t, { staleLists: true });
  const a = await next('creator', child.id);
  const b = await next('creator', child.id);
  save('atlas.json', pathProposal('Parent only'));
  await assert.rejects(check(a), /reserved subproblem/);
  const proposed = pathProposal('Accepted path', [child.id]);
  save('atlas.json', proposed);
  await submit(a);
  publish('atlas.json', proposed);
  save('atlas.json', pathProposal('Stale proposal', [child.id]));
  await assert.rejects(submit(b), /Task changed/);
  assert.equal(uploads.length, 1);
});

test('Design accepts multiple reservations and open PRs for the same scope', async t => {
  const { run, next, check, submit, save, prs, uploads, issues } = await fixture(t);
  const propose = async title => {
    const lease = await next('design', root.id);
    save(lease.file, { ...lease.template, title, statement: 'Find the relevant sources.' });
    return lease;
  };
  const first = await propose('First question');
  const second = await propose('Second question');
  assert.notEqual(first.file, second.file);
  assert.deepEqual((await run(['status'])).map(r => r.issue), [first.issue, second.issue]);
  await check(second);
  await submit(first);
  const third = await propose('Third question');
  await submit(second);
  assert.equal(new Set(prs.map(pr => pr.head)).size, 2);
  assert.deepEqual(uploads.map(upload => upload.path), [first.file, second.file]);
  assert.ok(prs[1].body.includes('Closes #' + second.issue));
  await run(['release', String(first.issue)]);
  await assert.rejects(check(first), /no longer active/);
  await check(third);
  issues[third.issue - 1].created_at = '2000-01-01T00:00:00Z';
  await assert.rejects(submit(third), /no longer active/);
  assert.equal(uploads.length, 2);
});

test('Design can immediately check and submit before a new issue appears in the list', async t => {
  const { next, check, submit, save, issues } = await fixture(t, { staleLists: true });
  const lease = await next('design', child.id);
  save(lease.file, { ...lease.template, title: 'Special case', statement: 'Find a reference.' });
  await check(lease);
  await submit(lease);
  assert.equal(issues.length, 1);
  assert.equal(issues[0].state, 'open');
});

test('Design creates independent Search and Calculate assignments with scoped leases', async t => {
  const { run, next, check, submit, publish, save, prs, uploads } = await fixture(t);
  const tasks = await run(['tasks', '--queue', 'design']);
  assert.deepEqual(tasks.map(t => t.id), [root.id, child.id]);
  for (const [queue, scopeId, answer] of [
    ['search', root.id, 'Relevant finding from https://example.org/article'],
    ['calculate', child.id, '## Method\nEnumerate the set\n## Result\n42'],
  ]) {
    const lease = await next('design', scopeId);
    assert.equal(lease.id, scopeId);
    assert.equal(lease.queue, 'design');
    assert.equal(lease.proofFile, 'atlas.json');
    assert.equal(lease.file, 'assignments/' + lease.template.id + '.json');
    const template = { ...lease.template, queue, title: 'Find a bound', statement: 'Check the given case.' };
    save(lease.file, { ...template, scopeId: scopeId === child.id ? root.id : child.id });
    await assert.rejects(check(lease), /reserved scope/);
    save(lease.file, template);
    await submit(lease);
    assert.equal(uploads.at(-1).path, lease.file);
    publish(lease.file, template);
    const task = await next(queue, template.id);
    assert.equal(task.queue, queue);
    assert.equal(task.id, template.id);
    assert.deepEqual(task.assignment, template);
    assert.equal(task.file, 'answers/' + template.id + '.md');
    await assert.rejects(next(queue, template.id), /unavailable/);
    save(task.file, 'insufficient');
    await assert.rejects(check(task), /source link|Method/);
    save(task.file, answer);
    publish(lease.file, { ...template, statement: 'Changed task' });
    await assert.rejects(check(task), /changed or completed/);
    publish(lease.file, template);
    await submit(task);
    assert.equal(uploads.at(-1).path, task.file);
    assert.ok(prs.at(-1).body.includes(template.id));
    publish(task.file, answer);
    assert.deepEqual(await run(['tasks', '--queue', queue]), []);
  }
});

test('one Design lease can instead propose one formal proof, never both outputs', async t => {
  const { next, check, submit, save, local, uploads, prs } = await fixture(t);
  const lease = await next('design', root.id);
  const category = { id: randomUUID(), name: 'Test' };
  const n = { id: randomUUID(), title: 'Proof', kind: 'lemma', statement: 'True', categoryId: category.id,
    problemIds: [root.id], taskType: 'standard', engine: 'lean', x: 0, y: 0, dependencies: [] };
  const proposal = { ...atlas, categories: [category], nodes: [n] };
  save('atlas.json', proposal);
  save(lease.file, lease.template);
  await assert.rejects(check(lease), /differs from GitHub/);
  local.delete(lease.file);
  await submit(lease);
  assert.equal(uploads.at(-1).path, 'atlas.json');
  assert.match(prs[0].body, /ProofAtlas map signature: test\./);
  assert.ok(!prs[0].body.includes('test.ticket'));
  const original = prs[0].body;
  n.x = 50;
  save('atlas.json', proposal);
  await submit(lease);
  assert.notEqual(prs[0].body, original);
  assert.equal(prs.length, 1);
});

test('paired Map Maker can organize empty circles and add scoped proof or information groups', async t => {
  const { run, next, check, save } = await fixture(t);
  const tasks = await run(['tasks', '--queue', 'mapmaker']);
  assert.deepEqual(tasks.map(t => t.id), [root.id, info.id, child.id]);
  for (const queue of ['mapmaker','creator','design']) {
    await assert.rejects(run(['next', '--queue', queue, '--model', 'human']), /paired AI/);
  }
  const lease = await next('mapmaker', root.id);
  await assert.rejects(next('mapmaker', root.id), /unavailable/);
  await assert.rejects(run(['next', child.id, '--queue', 'mapmaker', '--model', 'test-model']), /does not match/);
  const extra = { ...root, id: randomUUID(), name: 'New problem' };
  const entry = { kind: 'note', title: 'Fact', text: 'Example' };
  const notes = { ...info, id: randomUUID(), entries: [entry], problemId: extra.id };
  const proposal = { ...atlas, problems: [...atlas.problems, extra], subproblems: [child, notes] };
  save('atlas.json', proposal);
  assert.equal((await check(lease)).file, 'atlas.json');
  save('atlas.json', { ...proposal, subproblems: [child, { ...notes, problemId: info.id }] });
  await assert.rejects(check(lease), /proof problem/);
  save('atlas.json', { ...proposal, problems: [{ ...root, id: randomUUID() }, info, extra] });
  await assert.rejects(check(lease), /Preserve IDs/);
});
