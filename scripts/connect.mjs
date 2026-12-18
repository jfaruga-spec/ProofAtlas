#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';

const root = fileURLToPath(new URL('../', import.meta.url));
const site = 'https://jfaruga-spec.github.io/ProofAtlas/';
const loopback = '127.0.0.1';
const positive = n => Number.isSafeInteger(n) && n > 0;
const lifetime = 2 * 60 * 60 * 1000;
const pending = 10 * 60 * 1000;
const mapAgent = queue => ['creator','design','mapmaker'].includes(queue);
const validId = id => typeof id === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id);

function requireThat(ok, message) {
  if (!ok) throw new Error(message);
}

function run(binary, args, ticket = '') {
  return spawnSync(binary, args, {
    cwd: root, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, PROOFATLAS_PAIR_TICKET: ticket, GH_REPO: 'jfaruga-spec/ProofAtlas', GH_HOST: 'github.com', GH_PROMPT_DISABLED: '1' },
  });
}

function account() {
  const result = run('gh', ['api', '--hostname', 'github.com', 'user']);
  requireThat(result.status === 0, 'Install GitHub CLI and sign in to github.com with gh auth login --web.');
  const { id, login } = JSON.parse(result.stdout);
  requireThat(positive(id) && typeof login === 'string' && login.length, 'Invalid GitHub account.');
  return { userId: id, login };
}

function delegate(args, ticket) {
  const result = run(process.execPath, ['scripts/agent.mjs', ...args], ticket);
  requireThat(result.status === 0, result.stderr?.trim() || 'Agent command failed.');
  return JSON.parse(result.stdout);
}

// Serialize short local transitions and agent calls. Never write into the tracked tree.
function withSession(action) {
  const git = join(root, '.git');
  requireThat(lstatSync(git).isDirectory(), 'Run this command from a normal Git clone.');
  const dir = join(git, 'proofatlas');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  requireThat(lstatSync(dir).isDirectory(), 'Invalid session directory.');
  const file = join(dir, 'session.json');
  const lock = join(dir, 'session.lock');
  writeFileSync(lock, String(process.pid), { flag: 'wx', mode: 0o600 });
  try {
    const current = existsSync(file) && JSON.parse(readFileSync(file, 'utf8'));
    return action(current, data => {
      if (!data) return unlinkSync(file);
      const temp = file + '.' + randomBytes(8).toString('hex');
      writeFileSync(temp, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
      renameSync(temp, file);
    });
  } finally {
    unlinkSync(lock);
  }
}

function options(argv) {
  const { values: { queue, model, type = '', id = '' } } = parseArgs({
    args: argv, options: Object.fromEntries(['queue', 'model', 'type', 'id'].map(k => [k, { type: 'string' }])),
  });
  const typed = ['prove', 'checkstatement', 'checkproof'];
  requireThat([...typed, 'creator', 'mapmaker', 'english', 'librarian', 'design', 'search', 'calculate'].includes(queue), 'Choose a valid --queue.');
  requireThat(/^[a-zA-Z0-9._:/-]{1,100}$/.test(model || ''), 'Supply --model MODEL.');
  if (mapAgent(queue)) requireThat(!/^(human|manual|person|your_model_id)$/i.test(model) && /[a-z0-9]/i.test(model), 'Use the actual AI model ID to work on the map.');
  requireThat(!type || (typed.includes(queue) && ['computational', 'standard', 'research'].includes(type)), 'Invalid --type for this queue.');
  requireThat(!id || validId(id), 'Invalid --id.');
  return { queue, model, type, id };
}

async function verify(ticket, request, fetcher) {
  requireThat(typeof ticket === 'string' && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(ticket), 'Invalid ticket.');
  const init = { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(15000) };
  const config = await fetcher(site + 'data.json', init);
  requireThat(config.ok, 'Cannot load pairing settings.');
  const url = new URL((await config.json()).oauth.exchange);
  requireThat(url.protocol === 'https:' && url.hostname.endsWith('.workers.dev') && !url.port &&
    !url.username && !url.password && url.pathname === '/exchange' && !url.search && !url.hash, 'Invalid verification service.');
  const result = await fetcher(url.origin + '/verify-pair', {
    ...init, method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ticket }),
  });
  requireThat(result.ok, 'Approval could not be verified.');
  const verified = await result.json();
  requireThat(isDeepStrictEqual(verified.request, request) && positive(verified.expiresAt) &&
    verified.expiresAt > Date.now(), 'Approval expired or mismatched.');
  return verified.expiresAt;
}

function callbackPage(res) {
  const nonce = randomBytes(18).toString('base64');
  res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'nonce-" + nonce +
    "'; style-src 'nonce-" + nonce + "'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.end(`<!doctype html><html lang="en"><meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Connect computer · ProofAtlas</title>
  <style nonce="${nonce}">
    body{margin:0;min-height:100svh;display:grid;place-items:center;background:#0b0e12;color:#f4f2e9;font:16px/1.6 system-ui}
    main{max-width:27rem;padding:clamp(24px,6vw,46px);margin:18px;border:1px solid #303338;border-radius:20px;background:#14171c}
    header{display:flex;align-items:center;gap:14px;font:600 24px Georgia}
    i{display:block;width:32px;height:32px;border:1px dashed #ffdb3d;border-radius:50%;box-shadow:inset 0 0 0 8px #14171c;background:#ffdb3d}
    h1{font:normal clamp(30px,5vw,40px)/1.16 Georgia;margin:38px 0 14px}
    p{margin:0;color:#b9bdc3}small{display:block;color:#ffdb3d;margin-top:30px}
  </style>
  <main><header><i aria-hidden="true"></i>ProofAtlas</header>
  <section role="status" aria-live="polite"><h1 id="title">Checking approval…</h1>
  <p id="result">Keep this tab open while your computer verifies the request.</p></section>
  <small>Local connection · 127.0.0.1</small></main>
  <script nonce="${nonce}">
    const ticket = location.hash.slice(1);
    history.replaceState(null,'','/approve');
    const result = document.getElementById('result');
    const heading = document.getElementById('title');
    fetch('/approve',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ticket})})
      .then(r=>{
        if (!r.ok) throw Error();
        heading.textContent = 'Computer approved';
        result.textContent = 'You can close this tab and return to your coding agent. Approval covers one task for up to two hours.';
      }).catch(()=>{
        heading.textContent = 'Connection failed';
        result.textContent = 'Check that your browser and GitHub CLI use the same account. Ask your agent to start again with a fresh link.';
      });
  </script></html>`);
}

function pair(scope, { identify, session, print, fetcher, serverFactory = createServer }) {
  const identity = identify();
  const free = current => requireThat(!current || current.expiresAt <= Date.now(), 'Another session exists. Release or disconnect first.');
  session(free);
  return new Promise((resolvePair, reject) => {
    let request, busy = false, done = false;
    const deadline = Date.now() + pending;
    const server = serverFactory({ requestTimeout: 15000, headersTimeout: 10000 }, async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Connection', 'close');
      const deny = () => res.writeHead(403).end();
      const host = loopback + ':' + request.port;
      const origin = req.headers.origin;
      if (done || req.socket.remoteAddress !== loopback || req.headers.host !== host || req.url !== '/approve') return deny();
      if (req.method === 'GET' && (!origin || origin === new URL(site).origin || origin === 'http://' + host)) return callbackPage(res);
      if (req.method !== 'POST' || origin !== 'http://' + host || req.headers['content-type'] !== 'application/json' ||
          busy || !(Number(req.headers['content-length']) <= 8192)) return deny();
      busy = true;
      try {
        let body = '';
        for await (const chunk of req) body += chunk;
        const {ticket} = JSON.parse(body);
        const expires = await verify(ticket, request, fetcher);
        requireThat(isDeepStrictEqual(identity, identify()), 'GitHub account changed.');
        requireThat(!done && Date.now() < Math.min(deadline, expires), 'Approval expired.');
        const expiresAt = Math.min(expires, Date.now() + lifetime);
        session((current, save) => {
          free(current);
          save({ ...identity, ...scope, expiresAt, ...(mapAgent(scope.queue) ? {ticket} : {}) });
        });
        done = true;
        clearTimeout(timer);
        res.writeHead(204).end();
        server.close();
        resolvePair({ connected: true, ...identity, ...scope, expiresAt });
      } catch {
        deny();
      } finally {
        busy = false;
      }
    });
    const timer = setTimeout(() => {
      done = true;
      server.close();
      server.closeAllConnections();
      reject(new Error('Pairing timed out. Run start again.'));
    }, pending);
    server.once('error', error => { clearTimeout(timer); reject(error); });
    server.listen(0, loopback, () => {
      request = { nonce: randomBytes(32).toString('base64url'), port: server.address().port, ...identity, ...scope };
      print(site + '#pair/' + Buffer.from(JSON.stringify(request)).toString('base64url'));
    });
  });
}

export async function connect([command, ...argv], deps = {}) {
  const { identify = account, agent = delegate, session = withSession, print = console.log, fetcher = fetch } = deps;
  if (command === 'start') return pair(options(argv), { identify, session, print, fetcher, serverFactory: deps.serverFactory });
  requireThat(!argv.length && ['status', 'next', 'check', 'submit', 'release', 'disconnect'].includes(command),
    'Use start --queue QUEUE --model MODEL [--type TYPE] [--id ID] or next, check, submit, status, release, disconnect.');
  return session((current, save) => {
    requireThat(current, 'Run start first.');
    if (command === 'disconnect') {
      save(null);
      return { disconnected: true, leaseUnchanged: current.issue || null };
    }
    const { userId, login, expiresAt, issue, queue, model, type, id } = current;
    requireThat(positive(expiresAt) && expiresAt > Date.now(), 'Session expired. Run start again.');
    requireThat(isDeepStrictEqual({ userId, login }, identify()), 'GitHub account changed.');
    if (command === 'status' && !issue) return { userId, login, expiresAt, queue, model, type, id, claiming: !!current.claiming };
    if (mapAgent(queue) && !['status','release'].includes(command)) requireThat(current.ticket, 'Pair an AI agent to work on the map.');
    if (command === 'next') {
      requireThat(!issue && !current.claiming, 'Only one reservation per session. Check your GitHub issues.');
      // A failed command may already have created a lease. Do not retry an uncertain reservation.
      save({ ...current, claiming: true });
      const result = agent(['next', ...(id ? [id] : []), '--queue', queue, '--model', model, ...(type ? ['--type', type] : [])], current.ticket);
      if (result.available === 0 && !result.issue) save(current);
      else {
        requireThat(positive(result.issue) && result.queue === queue && validId(result.id) &&
          (!id || id === result.id) && (!type || result.taskType === type), 'Unexpected reservation. Check your GitHub issues.');
        save({ ...current, issue: result.issue, id: result.id });
      }
      return result;
    }
    requireThat(positive(issue), 'Run next first.');
    const result = agent([command, String(issue)], current.ticket);
    if (['submit', 'release'].includes(command)) save(null);
    return result;
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    console.log(JSON.stringify(await connect(process.argv.slice(2)), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
