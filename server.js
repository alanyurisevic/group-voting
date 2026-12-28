// Group Vote: a host opens a session with a short join code, people join from any
// browser, and the host runs live polls. One small Node process, state in memory.
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

// ---------- config ----------
const PORT = Number(process.env.PORT) || 3000;
const TRUST_PROXY = process.env.TRUST_PROXY === '1'; // set when behind Render/Fly/nginx
// Render puts Cloudflare in front of every service, and Cloudflare always overwrites this header.
// Anywhere else a visitor could send it themselves, so it is only read on Render.
const ON_RENDER = process.env.RENDER === 'true';
const SESSION_IDLE_MS = Number(process.env.SESSION_IDLE_HOURS || 4) * 3600e3;
const MAX_SESSIONS = Number(process.env.MAX_SESSIONS) || 100;
const MAX_SESSIONS_PER_IP = Number(process.env.MAX_SESSIONS_PER_IP) || 3;
const MAX_PLAYERS = Number(process.env.MAX_PLAYERS) || 200;
const MAX_SOCKETS = Number(process.env.MAX_SOCKETS) || 1000;
const MAX_SOCKETS_PER_IP = Number(process.env.MAX_SOCKETS_PER_IP) || 250; // a whole room can share one Wi-Fi address
const HELLO_MS = Number(process.env.HELLO_MS) || 10e3; // a socket that hasn't joined a session by then is closed
const MAX_POLLS = 50;
const MAX_OPTIONS = 8;

// Anti-spam gate: creating a session needs a host code. Set HOST_CODES to a
// comma-separated list. If unset, one random code is generated and printed.
let HOST_CODES = (process.env.HOST_CODES || '').split(',').map(s => s.trim()).filter(Boolean);
if (process.env.OPEN_HOSTING === '1') HOST_CODES = null; // anyone may host (rate limits still apply)
else if (HOST_CODES.length === 0) {
  HOST_CODES = [crypto.randomBytes(4).toString('hex')];
  console.log(`No HOST_CODES set. Host code for this run: ${HOST_CODES[0]}`);
}

// ---------- helpers ----------
const CODE_ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ'; // no vowels: no accidental words, no 0/O 1/I mixups
const newId = (n = 16) => crypto.randomBytes(n).toString('base64url');
function newJoinCode() {
  for (let i = 0; i < 1000; i++) {
    let c = '';
    for (let j = 0; j < 4; j++) c += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
    if (!sessions.has(c)) return c;
  }
  throw new Error('no codes left');
}
function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}
function cleanText(v, max) {
  if (typeof v !== 'string') return '';
  return v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}
function clientIp(req) {
  if (TRUST_PROXY) {
    const cf = ON_RENDER && req.headers['cf-connecting-ip'];
    if (cf) return String(cf).trim();
    // Proxies add to the end of this list; anything before the last entry can be made up by the visitor.
    const xf = req.headers['x-forwarded-for'];
    if (xf) return String(xf).split(',').pop().trim();
  }
  return req.socket.remoteAddress || 'unknown';
}

// Fixed-window rate limiter keyed by string.
function limiter(limit, windowMs) {
  const hits = new Map();
  setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (v.reset < now) hits.delete(k); }, 60e3).unref();
  const hit = key => {
    const now = Date.now();
    let e = hits.get(key);
    if (!e || e.reset < now) { e = { n: 0, reset: now + windowMs }; hits.set(key, e); }
    e.n++;
    return e.n <= limit;
  };
  // True once the limit is used up, without counting another hit.
  hit.full = key => { const e = hits.get(key); return !!e && e.reset >= Date.now() && e.n >= limit; };
  return hit;
}
const createLimit = limiter(5, 60 * 60e3);      // 5 new sessions per IP per hour
const badCodeLimit = limiter(10, 15 * 60e3);     // 10 wrong host codes per IP per 15 min
const joinLimit = limiter(30, 60e3);             // 30 join attempts per IP per minute

// ---------- state ----------
/** code -> session */
const sessions = new Map();

function createSession(ip) {
  const code = newJoinCode();
  const s = {
    code, ip,
    hostToken: newId(),
    title: '',
    created: Date.now(), touched: Date.now(),
    players: new Map(), // playerToken -> {id, name, joined}
    polls: [],          // {id, question, options[], open, showLive, votes: Map(playerId -> optionIndex), created}
    sockets: new Set(), // ws with ws.role / ws.playerToken
  };
  sessions.set(code, s);
  return s;
}

function endSession(s, reason) {
  for (const ws of s.sockets) {
    send(ws, { type: 'ended', reason });
    ws.close(4000, 'ended');
  }
  sessions.delete(s.code);
}

setInterval(() => {
  const now = Date.now();
  for (const s of sessions.values()) if (now - s.touched > SESSION_IDLE_MS) endSession(s, 'Session expired after inactivity.');
}, 60e3).unref();

function pollView(p, forHost, playerId) {
  const counts = new Array(p.options.length).fill(0);
  for (const i of p.votes.values()) counts[i]++;
  const showResults = forHost || !p.open || p.showLive;
  return {
    id: p.id, question: p.question, options: p.options, open: p.open, showLive: p.showLive,
    total: p.votes.size,
    counts: showResults ? counts : null,
    myVote: playerId != null && p.votes.has(playerId) ? p.votes.get(playerId) : null,
  };
}

function stateFor(s, ws) {
  if (ws.role === 'host') {
    const online = new Set([...s.sockets].filter(x => x.role === 'player').map(x => x.playerToken));
    return {
      type: 'state', role: 'host', code: s.code, title: s.title,
      players: [...s.players.entries()].map(([tok, p]) => ({ id: p.id, name: p.name, online: online.has(tok) })),
      polls: s.polls.map(p => pollView(p, true, null)),
    };
  }
  const me = s.players.get(ws.playerToken);
  return {
    type: 'state', role: 'player', code: s.code, title: s.title,
    me: me ? { name: me.name } : null,
    playerCount: s.players.size,
    polls: s.polls.map(p => pollView(p, false, me ? me.id : null)),
  };
}

function send(ws, msg) { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); }
function broadcast(s) { s.touched = Date.now(); for (const ws of s.sockets) send(ws, stateFor(s, ws)); }

// ---------- HTTP ----------
const PUBLIC = path.join(__dirname, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };
const SEC_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; connect-src 'self' ws: wss:; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
};

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json', ...SEC_HEADERS });
  res.end(JSON.stringify(body));
}

function readBody(req, cb) {
  let data = '';
  req.on('data', c => { data += c; if (data.length > 4096) req.destroy(); });
  req.on('end', () => { try { cb(JSON.parse(data || '{}')); } catch { cb(null); } });
}

const server = http.createServer((req, res) => {
  let url;
  try { url = new URL(req.url, 'http://x'); } catch { return json(res, 400, { error: 'Bad request.' }); }
  const ip = clientIp(req);

  if (req.method === 'GET' && url.pathname === '/api/config') {
    return json(res, 200, { hostCodeRequired: HOST_CODES !== null });
  }

  if (req.method === 'POST' && url.pathname === '/api/sessions') {
    return readBody(req, body => {
      if (!body) return json(res, 400, { error: 'Bad request.' });
      if (HOST_CODES !== null) {
        // Checked before the code itself, so a blocked visitor can't tell when they guess right.
        if (badCodeLimit.full(ip)) return json(res, 429, { error: 'Too many wrong host codes. Try again in 15 minutes.' });
        const given = cleanText(body.hostCode, 100);
        const ok = HOST_CODES.some(c => safeEqual(c, given));
        if (!ok) {
          badCodeLimit(ip);
          return json(res, 403, { error: 'That host code is not right.' });
        }
      }
      if (!createLimit(ip)) return json(res, 429, { error: 'Too many sessions created from here. Try again later.' });
      if (sessions.size >= MAX_SESSIONS) return json(res, 503, { error: 'The server is full right now. Try again later.' });
      const mine = [...sessions.values()].filter(s => s.ip === ip).length;
      if (mine >= MAX_SESSIONS_PER_IP) return json(res, 429, { error: `You already have ${mine} sessions running. End one first.` });
      const s = createSession(ip);
      s.title = cleanText(body.title, 80);
      return json(res, 200, { code: s.code, hostToken: s.hostToken });
    });
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
  let file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
  if (/^[A-Za-z]{4}$/.test(file)) file = 'index.html'; // /ABCD join links
  const full = path.join(PUBLIC, path.normalize(file));
  if (!full.startsWith(PUBLIC + path.sep)) { res.writeHead(404); return res.end(); }
  fs.readFile(full, (err, buf) => {
    if (err) { res.writeHead(404, SEC_HEADERS); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(full)] || 'application/octet-stream', 'Cache-Control': 'no-cache', ...SEC_HEADERS });
    res.end(buf);
  });
});

// ---------- WebSocket ----------
const socketsByIp = new Map(); // ip -> open sockets
const wss = new WebSocketServer({
  server, path: '/ws', maxPayload: 8 * 1024,
  verifyClient: ({ req }, done) => {
    if (wss.clients.size >= MAX_SOCKETS) return done(false, 503);
    if ((socketsByIp.get(clientIp(req)) || 0) >= MAX_SOCKETS_PER_IP) return done(false, 429);
    done(true);
  },
});

wss.on('connection', (ws, req) => {
  // Bad frames and oversized messages arrive here; ws closes the socket itself. Without a listener Node would exit.
  ws.on('error', () => {});
  ws.ip = clientIp(req);
  socketsByIp.set(ws.ip, (socketsByIp.get(ws.ip) || 0) + 1);
  const hello = setTimeout(() => { if (!ws.session) ws.terminate(); }, HELLO_MS);
  ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });
  let second = 0, count = 0; // at most 20 messages a second

  ws.on('message', raw => {
    const now = Math.floor(Date.now() / 1000);
    if (now !== second) { second = now; count = 0; }
    if (++count > 20) return;
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m.type !== 'string') return;
    try { handle(ws, m); } catch (e) { console.error(e); send(ws, { type: 'error', error: 'Something went wrong.' }); }
  });
  ws.on('close', () => {
    clearTimeout(hello);
    const left = socketsByIp.get(ws.ip) - 1;
    if (left > 0) socketsByIp.set(ws.ip, left); else socketsByIp.delete(ws.ip);
    if (ws.session) { ws.session.sockets.delete(ws); if (sessions.has(ws.session.code)) broadcast(ws.session); }
  });
});

setInterval(() => {
  for (const ws of wss.clients) { if (!ws.alive) { ws.terminate(); continue; } ws.alive = false; ws.ping(); }
}, 30e3).unref();

function handle(ws, m) {
  // --- attach to a session ---
  if (m.type === 'host' || m.type === 'join') {
    if (ws.session) return;
    if (m.type === 'join' && !joinLimit(ws.ip)) return send(ws, { type: 'fatal', error: 'Too many attempts. Wait a minute and try again.' });
    const s = sessions.get(cleanText(m.code, 8).toUpperCase());
    if (!s) return send(ws, { type: 'fatal', error: 'No session with that code. Check it and try again.' });

    if (m.type === 'host') {
      if (!safeEqual(s.hostToken, cleanText(m.hostToken, 64))) return send(ws, { type: 'fatal', error: 'You are not the host of this session.' });
      ws.role = 'host';
    } else {
      let tok = cleanText(m.playerToken, 64);
      let p = tok && s.players.get(tok);
      if (!p) {
        const name = cleanText(m.name, 24);
        if (!name) return send(ws, { type: 'fatal', error: 'Pick a name to join.', needName: true });
        if (s.players.size >= MAX_PLAYERS) return send(ws, { type: 'fatal', error: 'This session is full.' });
        const taken = [...s.players.values()].some(x => x.name.toLowerCase() === name.toLowerCase());
        if (taken) return send(ws, { type: 'fatal', error: 'Someone already has that name. Pick another.', needName: true });
        tok = newId();
        p = { id: newId(6), name, joined: Date.now() };
        s.players.set(tok, p);
      }
      ws.role = 'player';
      ws.playerToken = tok;
      send(ws, { type: 'joined', playerToken: tok });
    }
    ws.session = s;
    s.sockets.add(ws);
    return broadcast(s);
  }

  const s = ws.session;
  if (!s || !sessions.has(s.code)) return;

  // --- player actions ---
  if (ws.role === 'player') {
    if (m.type === 'vote') {
      const me = s.players.get(ws.playerToken);
      const p = s.polls.find(x => x.id === m.pollId);
      if (!me || !p || !p.open) return;
      const i = Number(m.option);
      if (!Number.isInteger(i) || i < 0 || i >= p.options.length) return;
      p.votes.set(me.id, i);
      return broadcast(s);
    }
    if (m.type === 'leave') {
      const me = s.players.get(ws.playerToken);
      if (me) for (const p of s.polls) if (p.open) p.votes.delete(me.id);
      s.players.delete(ws.playerToken);
      s.sockets.delete(ws);
      send(ws, { type: 'ended', reason: 'You left the session.' });
      ws.close();
      return broadcast(s);
    }
    return;
  }

  // --- host actions ---
  if (ws.role !== 'host') return;
  switch (m.type) {
    case 'createPoll': {
      if (s.polls.length >= MAX_POLLS) return send(ws, { type: 'error', error: `A session can hold ${MAX_POLLS} polls.` });
      const question = cleanText(m.question, 200);
      const options = (Array.isArray(m.options) ? m.options : []).map(o => cleanText(o, 80)).filter(Boolean).slice(0, MAX_OPTIONS);
      if (!question) return send(ws, { type: 'error', error: 'Write a question.' });
      if (options.length < 2) return send(ws, { type: 'error', error: 'Add at least two options.' });
      if (new Set(options.map(o => o.toLowerCase())).size !== options.length) return send(ws, { type: 'error', error: 'Options must be different.' });
      if (m.closeOthers !== false) for (const p of s.polls) p.open = false;
      s.polls.push({ id: newId(6), question, options, open: true, showLive: !!m.showLive, votes: new Map(), created: Date.now() });
      return broadcast(s);
    }
    case 'setOpen': {
      const p = s.polls.find(x => x.id === m.pollId); if (!p) return;
      p.open = !!m.open; return broadcast(s);
    }
    case 'setShowLive': {
      const p = s.polls.find(x => x.id === m.pollId); if (!p) return;
      p.showLive = !!m.showLive; return broadcast(s);
    }
    case 'deletePoll': {
      s.polls = s.polls.filter(x => x.id !== m.pollId); return broadcast(s);
    }
    case 'kick': {
      for (const [tok, p] of s.players) if (p.id === m.playerId) {
        s.players.delete(tok);
        for (const poll of s.polls) poll.votes.delete(p.id);
        for (const x of s.sockets) if (x.playerToken === tok) { send(x, { type: 'ended', reason: 'The host removed you from the session.' }); x.close(); s.sockets.delete(x); }
      }
      return broadcast(s);
    }
    case 'end':
      return endSession(s, 'The host ended the session.');
  }
}

server.listen(PORT, () => console.log(`Group Vote listening on http://localhost:${PORT}`));
