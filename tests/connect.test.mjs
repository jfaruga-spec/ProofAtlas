import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { connect } from '../scripts/connect.mjs';

const identity = { userId: 123, login: 'test-participant' };
const id = '00000000-0000-0000-0000-000000000001';
const scope = { queue: 'prove', model: 'test-model', type: 'research', id };
const start = ['start', '--queue', scope.queue, '--model', scope.model, '--type', scope.type, '--id', id];
const ticket = 'ticket.signature';
const exchange = 'https://test.example.workers.dev/exchange';

function mock() {
  const state = {
    identity, saved: null, calls: [],
    identify: () => state.identity,
    session: fn => fn(state.saved, next => { state.saved = next; }),
    agent: args => {
      state.calls.push(args);
      if (args[0] === 'next') return { issue: 41, queue: scope.queue, taskType: scope.type, id };
      return { ok: true };
    },
  };
  return state;
}

async function local(handler, port, { method = 'POST', path = '/approve', host = '127.0.0.1:' + port,
  origin = 'http://127.0.0.1:' + port, body = JSON.stringify({ ticket }) } = {}) {
  const req = Object.assign(Readable.from([body]), {
    method, url: path, socket: { remoteAddress: '127.0.0.1' },
    headers: { host, origin, 'content-type': 'application/json', 'content-length': String(body.length) },
  });
  const res = {
    status: 200, headers: {},
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    writeHead(status) { this.status = status; return this; },
    end(text) { this.text = text; },
  };
  await handler(req, res);
  return res;
}

test('loopback approval checks origin, host, ticket, exact scope and account before saving', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const deps = mock();
  let handler, closed = false;
  deps.serverFactory = (_, receive) => {
    handler = receive;
    return {
      once() {},
      address: () => ({ port: 53210 }),
      listen(port, addr, ready) {
        assert.equal(port, 0);
        assert.equal(addr, '127.0.0.1');
        ready();
      },
      close() { closed = true; },
    };
  };
  let resolveUrl;
  const url = new Promise(resolve => { resolveUrl = resolve; });
  deps.print = resolveUrl;
  let endpoint = exchange, verified;
  const calls = [];
  deps.fetcher = async (target, init) => {
    calls.push({ target, init });
    if (target === 'https://jfaruga-spec.github.io/ProofAtlas/data.json') return Response.json({ oauth: { exchange: endpoint } });
    return Response.json(verified);
  };
  const before = Date.now();
  const ready = connect(start, deps);
  const link = await Promise.race([url, ready]);
  assert.match(link, /^https:\/\/jfaruga-spec\.github\.io\/ProofAtlas\/#pair\/[\w-]+$/);
  const req = JSON.parse(Buffer.from(link.split('#pair/')[1], 'base64url'));
  const { port, nonce } = req;
  assert.ok(port > 0 && port <= 65535);
  assert.match(nonce, /^[\w-]{43}$/);
  assert.deepEqual(req, { nonce, port, ...identity, ...scope });
  const send = options => local(handler, port, options);
  const page = await send({ method: 'GET' });
  assert.equal(page.status, 200);
  assert.match(page.headers['content-security-policy'], /frame-ancestors 'none'/);
  assert.match(page.text, /history.replaceState/);
  assert.equal(page.headers['cache-control'], 'no-store');
  for (const bad of [{ host: 'localhost:' + port }, { origin: 'https://example.com' }, { path: '/' },
    { method: 'OPTIONS' }, { body: '{}' }, { body: 'x'.repeat(8193) }]) {
    const denied = await send(bad);
    assert.equal(denied.status, 403);
    assert.equal(denied.headers['access-control-allow-origin'], undefined);
  }
  assert.equal(calls.length, 0);
  for (endpoint of ['http://test.workers.dev/exchange', 'https://workers.dev.invalid/exchange', 'https://x.workers.dev/other']) {
    assert.equal((await send()).status, 403);
  }
  assert.equal(calls.length, 3);
  endpoint = exchange;
  const expiresAt = Date.now() + 60_000;
  for (const field of Object.keys(req)) {
    verified = { request: { ...req, [field]: 'altered' }, expiresAt };
    assert.equal((await send()).status, 403);
  }
  verified = { request: req, expiresAt: before };
  assert.equal((await send()).status, 403);
  verified.expiresAt = expiresAt;
  deps.identity = { ...identity, userId: 987 };
  assert.equal((await send()).status, 403);
  assert.equal(deps.saved, null);
  deps.identity = identity;
  assert.equal((await send()).status, 204);
  assert.equal(closed, true);
  assert.equal((await send()).status, 403);
  const result = await ready;
  assert.equal(result.connected, true);
  assert.deepEqual(deps.saved, { ...identity, ...scope, expiresAt: result.expiresAt });
  assert.equal(result.expiresAt, expiresAt);
  assert.equal(calls.at(-1).target, 'https://test.example.workers.dev/verify-pair');
  assert.equal(calls.at(-1).init.redirect, 'error');
  assert.equal(calls.at(-1).init.method, 'POST');
  assert.deepEqual(JSON.parse(calls.at(-1).init.body), { ticket });
});

test('rejects invalid scopes, identity changes, expiry and arbitrary commands before delegation', async () => {
  const deps = mock();
  for (const args of [['--id', 'no'], ['--model', 'a b'], ['--queue', 'merge'], ['--type', 'no'],
    ['--queue', 'english'], ['--queue', 'mapreview'], ['--decision', 'approve']]) {
    await assert.rejects(connect([...start, ...args], deps));
  }
  deps.saved = { ...scope, ...identity, expiresAt: Date.now() - 1 };
  await assert.rejects(connect(['next'], deps), /expired/);
  deps.saved.expiresAt = Date.now() + 60000;
  deps.identity = { ...identity, userId: 321 };
  await assert.rejects(connect(['next'], deps), /changed/);
  deps.identity = identity;
  for (const args of [['check'], ['submit'], ['review'], ['release', '123'], ['next', '--queue', 'english']]) {
    await assert.rejects(connect(args, deps));
  }
  assert.deepEqual(deps.calls, []);
});

test('one approved lease only, close after success, disconnect never mutates GitHub', async () => {
  for (const command of ['submit', 'release', 'disconnect']) {
    const deps = mock();
    deps.saved = { ...scope, ...identity, expiresAt: Date.now() + 60000 };
    await connect(['next'], deps);
    assert.deepEqual(deps.calls[0], ['next', id, '--queue', scope.queue, '--model', scope.model, '--type', scope.type]);
    await assert.rejects(connect(['next'], deps), /Only one/);
    await connect(['check'], deps);
    await connect(['status'], deps);
    await connect([command], deps);
    const expected = [['check', '41'], ['status', '41']];
    if (command !== 'disconnect') expected.push([command, '41']);
    assert.deepEqual(deps.calls.slice(1), expected);
    assert.equal(deps.saved, null);
    await assert.rejects(connect(['next'], deps), /start/);
  }
});

test('uncertain reservation blocks retries and unsupported decisions', async () => {
  const deps = mock();
  deps.saved = { ...scope, ...identity, expiresAt: Date.now() + 60000 };
  deps.agent = () => ({ issue: 25, queue: 'prove', taskType: 'standard', id });
  await assert.rejects(connect(['next'], deps), /Unexpected reservation/);
  await assert.rejects(connect(['next'], deps), /Only one/);
  await assert.rejects(connect(['review', '--decision', 'approve'], deps), /Use start/);
});

test('a real loopback listener accepts the signed scope once and closes', async () => {
  const deps = mock();
  let resolveUrl;
  const url = new Promise(resolve => { resolveUrl = resolve; });
  deps.print = resolveUrl;
  let request;
  deps.fetcher = async target => target.endsWith('/data.json')
    ? Response.json({ oauth: { exchange } })
    : Response.json({ request, expiresAt: Date.now() + 60_000 });
  const ready = connect(start, deps);
  const link = await Promise.race([url,ready]);
  request = JSON.parse(Buffer.from(link.split('#pair/')[1], 'base64url'));
  const origin = 'http://127.0.0.1:' + request.port;
  const endpoint = origin + '/approve';
  const page = await fetch(endpoint);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Computer approved/);
  const result = await fetch(endpoint, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ticket}) });
  assert.equal(result.status, 204);
  assert.equal((await ready).connected, true);
  await assert.rejects(fetch(endpoint));
  assert.deepEqual(deps.calls, []);
});
test('pairing secrets pass only to the scoped agent process and never appear in status',async()=>{
  for (const queue of ['creator','design','mapmaker']) {
    const deps = mock();
    deps.saved={ ...scope, ...identity, queue, type:'', expiresAt:Date.now()+60000 };
    await assert.rejects(connect(['next'],deps),/Pair an AI/);
    deps.saved.ticket=ticket;
    assert.equal('ticket' in await connect(['status'],deps),false);
    deps.agent=(args,secret)=>{
      assert.equal(secret,ticket);
      assert.ok(!JSON.stringify(args).includes(ticket));
      return {issue:82,queue,id};
    };
    await connect(['next'],deps);
    await connect(['submit'],deps);
    assert.equal(deps.saved,null);
    await assert.rejects(connect(['start','--queue',queue,'--model','human'],deps),/model ID/);
  }
});
