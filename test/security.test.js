'use strict';
// Each test runs its own copy of the server and sends it something hostile.
const { test } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const WebSocket = require('ws');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const freePort = () => new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });

async function start(t, env = {}) {
  const port = await freePort();
  const proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, RENDER: '', TRUST_PROXY: '', OPEN_HOSTING: '', HOST_CODES: 'right-code', ...env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'ignore'] });
  t.after(() => proc.kill());
  await new Promise(r => proc.stdout.on('data', d => String(d).includes('listening') && r()));
  const base = `http://127.0.0.1:${port}`;
  return {
    port,
    up: async () => { await sleep(300); assert.equal(proc.exitCode, null, 'the server crashed'); assert.equal((await fetch(base + '/')).status, 200); },
    host: (hostCode, headers = {}) => fetch(base + '/api/sessions', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ hostCode, title: 'Test' }) }),
    // Resolves to the open socket, or to the HTTP status that refused it.
    socket: () => new Promise(r => { const w = new WebSocket(`ws://127.0.0.1:${port}/ws`); w.on('error', () => {}); w.on('open', () => r(w)); w.on('unexpected-response', (_, res) => { r(res.statusCode); w.terminate(); }); }),
  };
}
const raw = (port, text) => new Promise(r => { let out = ''; const c = net.connect(port, '127.0.0.1', () => c.write(text)); c.on('data', d => { out += d; c.end(); }); c.on('error', () => {}); c.on('close', () => r(out)); });
const message = (w, type) => new Promise(r => w.on('message', d => { const m = JSON.parse(d); if (m.type === type) r(m); }));

test('a malformed address gets a 400', async t => {
  const s = await start(t);
  assert.match(await raw(s.port, 'GET // HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'), /^HTTP\/1\.1 400/);
  await s.up();
});

test('an oversized message closes only that socket', async t => {
  const s = await start(t), w = await s.socket();
  const closed = new Promise(r => w.on('close', r));
  w.send('x'.repeat(9000)); await closed; await s.up();
});

test('a broken socket frame closes only that socket', async t => {
  const s = await start(t), w = await s.socket();
  const closed = new Promise(r => w.on('close', r));
  w._socket.write(Buffer.from([0xff, 0xff, 0xff, 0xff])); await closed; await s.up();
});

test('after 10 wrong host codes even the right one is refused', async t => {
  const s = await start(t);
  for (let i = 0; i < 10; i++) assert.equal((await s.host('wrong' + i)).status, 403);
  assert.equal((await s.host('wrong')).status, 429);
  assert.equal((await s.host('right-code')).status, 429);
});

test('a made-up X-Forwarded-For entry does not reset the limit', async t => {
  const s = await start(t, { TRUST_PROXY: '1' });
  const codes = []; for (let i = 0; i < 12; i++) codes.push((await s.host('wrong', { 'x-forwarded-for': `10.0.0.${i}, 9.9.9.9` })).status);
  assert.deepEqual(codes, [...Array(10).fill(403), 429, 429]);
  assert.equal((await s.host('right-code', { 'x-forwarded-for': '8.8.8.8' })).status, 200, 'other visitors are not blocked');
});

test('on Render the limit follows the Cloudflare address, elsewhere that header is ignored', async t => {
  const render = await start(t, { TRUST_PROXY: '1', RENDER: 'true' }), other = await start(t, { TRUST_PROXY: '1' });
  const forged = i => ({ 'x-forwarded-for': `10.0.0.${i}, 172.16.0.${i}` });
  for (let i = 0; i < 10; i++) await render.host('wrong', { ...forged(i), 'cf-connecting-ip': '9.9.9.9' });
  assert.equal((await render.host('right-code', { ...forged(99), 'cf-connecting-ip': '9.9.9.9' })).status, 429);
  assert.equal((await render.host('right-code', { ...forged(99), 'cf-connecting-ip': '8.8.8.8' })).status, 200);
  for (let i = 0; i < 10; i++) await other.host('wrong', { 'x-forwarded-for': '9.9.9.9', 'cf-connecting-ip': `10.0.0.${i}` });
  assert.equal((await other.host('right-code', { 'x-forwarded-for': '9.9.9.9', 'cf-connecting-ip': '10.0.0.99' })).status, 429);
});

test('open sockets are capped per address, and closing one frees its place', async t => {
  const s = await start(t, { MAX_SOCKETS_PER_IP: '3' });
  const open = [await s.socket(), await s.socket(), await s.socket()];
  assert.equal(await s.socket(), 429);
  open[0].close(); await sleep(200);
  assert.equal(typeof (await s.socket()), 'object');
});

test('a silent socket is dropped, but a host and voter stay connected and can vote', async t => {
  const s = await start(t, { HELLO_MS: '400' });
  const { code, hostToken } = await (await s.host('right-code')).json();
  const silent = await s.socket(), host = await s.socket(), voter = await s.socket();
  const joined = message(voter, 'joined');
  host.send(JSON.stringify({ type: 'host', code, hostToken })); voter.send(JSON.stringify({ type: 'join', code, name: 'Maya' })); await joined;
  await sleep(800);
  assert.equal(silent.readyState, WebSocket.CLOSED);
  let state; host.on('message', d => { state = JSON.parse(d); }); voter.on('message', d => { const m = JSON.parse(d); if (m.polls?.[0] && m.polls[0].myVote == null) voter.send(JSON.stringify({ type: 'vote', pollId: m.polls[0].id, option: 1 })); });
  host.send(JSON.stringify({ type: 'createPoll', question: 'Lunch?', options: ['Tacos', 'Ramen'] }));
  await sleep(300);
  assert.deepEqual(state.polls[0].counts, [0, 1]);
});
