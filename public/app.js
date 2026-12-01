'use strict';
// Tiny DOM helper: all user text goes through textContent, never innerHTML.
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) el.append(k.nodeType ? k : String(k));
  return el;
}
const $app = document.getElementById('app');
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
  del(k) { try { localStorage.removeItem(k); } catch {} },
};
function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, 3000);
}
function joinUrl(code) { return location.origin + '/' + code; }

// ---------- connection ----------
let conn = null;
function connect(hello, onMsg) {
  if (conn) conn.stop();
  let ws, stopped = false, delay = 500, statusCb = () => {};
  const open = () => {
    ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws');
    ws.onopen = () => { delay = 500; ws.send(JSON.stringify(hello())); statusCb(true); };
    ws.onmessage = e => { let m; try { m = JSON.parse(e.data); } catch { return; } onMsg(m); };
    ws.onclose = () => { statusCb(false); if (!stopped) setTimeout(open, delay = Math.min(delay * 2, 8000)); };
  };
  open();
  conn = {
    send: m => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); else toast('Reconnecting, try again in a moment.'); },
    stop: () => { stopped = true; ws && ws.close(); },
    onStatus: cb => { statusCb = cb; },
  };
  return conn;
}

// ---------- routing ----------
function route() {
  const params = new URLSearchParams(location.search);
  const hostCode = params.get('host');
  const pathCode = location.pathname.slice(1).toUpperCase();
  if (hostCode && store.get('gv:host:' + hostCode.toUpperCase())) return hostView(hostCode.toUpperCase());
  if (/^[A-Z]{4}$/.test(pathCode)) {
    if (store.get('gv:player:' + pathCode)) return playerView(pathCode);
    return homeView(pathCode);
  }
  homeView('');
}
window.addEventListener('popstate', route);
function go(url) { history.pushState(null, '', url); route(); }

// ---------- home ----------
async function homeView(prefill, errorMsg) {
  if (conn) { conn.stop(); conn = null; }
  $app.replaceChildren();
  let hostCodeRequired = true;
  try { hostCodeRequired = (await (await fetch('/api/config')).json()).hostCodeRequired; } catch {}

  const codeIn = h('input', { type: 'text', class: 'code', id: 'join-code', maxlength: 4, autocomplete: 'off', autocapitalize: 'characters', placeholder: 'ABCD', value: prefill });
  const nameIn = h('input', { type: 'text', id: 'join-name', maxlength: 24, autocomplete: 'nickname', placeholder: 'Your name' });
  const joinErr = h('div', { class: 'err', role: 'alert' }, errorMsg || '');
  const joinForm = h('form', { class: 'card', onsubmit: e => {
      e.preventDefault();
      const code = codeIn.value.trim().toUpperCase();
      if (!/^[A-Z]{4}$/.test(code)) { joinErr.textContent = 'Codes are 4 letters.'; return; }
      if (!nameIn.value.trim()) { joinErr.textContent = 'Pick a name.'; return; }
      sessionStorage.setItem('gv:pendingName', nameIn.value.trim());
      store.set('gv:player:' + code, 'pending');
      go('/' + code);
    } },
    h('h2', {}, 'Join a session'),
    h('label', { for: 'join-code' }, 'Room code'), codeIn,
    h('label', { for: 'join-name' }, 'Your name'), nameIn,
    joinErr,
    h('button', { class: 'primary', type: 'submit' }, 'Join'));

  const hcIn = h('input', { type: 'password', id: 'host-code', autocomplete: 'off', placeholder: 'Host code' });
  const titleIn = h('input', { type: 'text', id: 'host-title', maxlength: 80, placeholder: 'Friday team lunch (optional)' });
  const hostErr = h('div', { class: 'err', role: 'alert' });
  const hostBtn = h('button', { class: 'primary', type: 'submit' }, 'Start a session');
  const hostForm = h('form', { class: 'card', onsubmit: async e => {
      e.preventDefault(); hostErr.textContent = ''; hostBtn.disabled = true;
      try {
        const r = await fetch('/api/sessions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ hostCode: hcIn.value, title: titleIn.value }) });
        const j = await r.json();
        if (!r.ok) { hostErr.textContent = j.error || 'Could not start a session.'; return; }
        store.set('gv:host:' + j.code, j.hostToken);
        go('/?host=' + j.code);
      } catch { hostErr.textContent = 'Could not reach the server.'; }
      finally { hostBtn.disabled = false; }
    } },
    h('h2', {}, 'Host a session'),
    h('label', { for: 'host-title' }, 'Session name'), titleIn,
    hostCodeRequired ? [h('label', { for: 'host-code' }, 'Host code'), hcIn,
      h('p', { class: 'muted small', style: 'margin-top:6px' }, 'Ask the organizer for the host code. It keeps bots and spam sessions out.')] : null,
    hostErr, hostBtn);

  let mine = []; try { mine = Object.keys(localStorage) } catch {}
  mine = mine.filter(k => k.startsWith('gv:host:')).map(k => k.slice(8));
  $app.append(
    h('h1', {}, 'Group Vote'),
    h('p', { class: 'muted' }, 'Join with the 4-letter code on the host’s screen, or start your own session.'),
    h('div', { class: 'grid2' }, joinForm, hostForm),
    mine.length ? h('p', { class: 'small muted' }, 'Your sessions: ', mine.map(c => h('button', { class: 'link', onclick: () => go('/?host=' + c) }, c))) : null,
  );
  (prefill ? nameIn : codeIn).focus();
}

// ---------- shared poll rendering ----------
function pollCard(p, { host, onVote }) {
  const counts = p.counts;
  const max = counts ? Math.max(1, ...counts) : 1;
  const opts = p.options.map((o, i) => {
    const n = counts ? counts[i] : null;
    const pct = counts && p.total ? Math.round(100 * n / p.total) : 0;
    const clickable = !host && p.open;
    return h(clickable ? 'button' : 'div', {
        class: 'opt' + (p.myVote === i ? ' mine' : ''),
        'aria-pressed': clickable ? String(p.myVote === i) : null,
        onclick: clickable ? () => onVote(i) : null,
      },
      counts ? h('span', { class: 'bar', style: `width:${(100 * n / max) * (p.total ? 1 : 0)}%` }) : null,
      h('span', { class: 'lbl' },
        h('span', {}, (p.myVote === i ? '✓ ' : '') + o),
        counts ? h('span', { class: 'n' }, `${n} · ${pct}%`) : null));
  });
  return h('section', { class: 'card' },
    h('div', { class: 'row spread' },
      h('span', { class: 'pill' + (p.open ? '' : ' closed') }, p.open ? 'Voting open' : 'Closed'),
      h('span', { class: 'muted small' }, `${p.total} vote${p.total === 1 ? '' : 's'}`)),
    h('p', { class: 'big-q' }, p.question),
    h('div', { class: 'opts' }, opts),
    !host && p.open && !counts ? h('p', { class: 'muted small', style: 'margin-top:10px' }, p.myVote == null ? 'Tap an option to vote. You can change it until voting closes.' : 'Vote saved. Results show when the host closes voting.') : null,
    host ? h('div', { class: 'row', style: 'margin-top:12px' },
      h('button', { onclick: () => conn.send({ type: 'setOpen', pollId: p.id, open: !p.open }) }, p.open ? 'Close voting' : 'Reopen voting'),
      h('label', { class: 'check', style: 'margin:0' },
        h('input', { type: 'checkbox', checked: p.showLive, onchange: e => conn.send({ type: 'setShowLive', pollId: p.id, showLive: e.target.checked }) }),
        'Voters see results live'),
      h('button', { class: 'link danger', onclick: () => { if (confirm('Delete this poll?')) conn.send({ type: 'deletePoll', pollId: p.id }); } }, 'Delete')) : null);
}

function statusLine() {
  const dot = h('span', { class: 'status' });
  const txt = h('span', {}, 'Live');
  conn.onStatus(ok => { dot.className = 'status' + (ok ? '' : ' off'); txt.textContent = ok ? 'Live' : 'Reconnecting…'; });
  return h('span', { class: 'small muted' }, dot, txt);
}

// ---------- host ----------
function hostView(code) {
  const token = store.get('gv:host:' + code);
  $app.replaceChildren();
  const titleEl = h('p', { class: 'muted', style: 'margin:0' });
  const playersEl = h('div', { class: 'players' });
  const countEl = h('h2', { style: 'margin:0' });
  const pollsEl = h('div');

  // New poll form (built once so typing survives live updates)
  const qIn = h('input', { type: 'text', id: 'poll-q', maxlength: 200, placeholder: 'Where should we eat?' });
  const optsBox = h('div');
  const addOpt = (val = '') => {
    if (optsBox.children.length >= 8) return;
    const inp = h('input', { type: 'text', maxlength: 80, placeholder: 'Option ' + (optsBox.children.length + 1), value: val, 'aria-label': 'Option' });
    const row = h('div', { class: 'optrow' }, inp, h('button', { type: 'button', 'aria-label': 'Remove option', onclick: () => { if (optsBox.children.length > 2) row.remove(); } }, '✕'));
    optsBox.append(row);
    return inp;
  };
  addOpt(); addOpt();
  const liveIn = h('input', { type: 'checkbox', id: 'poll-live' });
  const formErr = h('div', { class: 'err', role: 'alert' });
  const form = h('form', { class: 'card', onsubmit: e => {
      e.preventDefault(); formErr.textContent = '';
      const options = [...optsBox.querySelectorAll('input')].map(i => i.value.trim()).filter(Boolean);
      if (!qIn.value.trim()) { formErr.textContent = 'Write a question.'; return; }
      if (options.length < 2) { formErr.textContent = 'Add at least two options.'; return; }
      conn.send({ type: 'createPoll', question: qIn.value, options, showLive: liveIn.checked });
      qIn.value = ''; optsBox.replaceChildren(); addOpt(); addOpt();
    } },
    h('h2', {}, 'New poll'),
    h('label', { for: 'poll-q' }, 'Question'), qIn,
    h('label', {}, 'Options'), optsBox,
    h('button', { type: 'button', class: 'link', onclick: () => { const i = addOpt(); i && i.focus(); } }, '+ Add option'),
    h('label', { class: 'check' }, liveIn, 'Voters see results while voting is open'),
    formErr,
    h('button', { class: 'primary', type: 'submit' }, 'Start poll'),
    h('p', { class: 'muted small', style: 'margin-top:8px' }, 'Starting a poll closes any poll that is still open.'));

  connect(() => ({ type: 'host', code, hostToken: token }), m => {
    if (m.type === 'state') {
      titleEl.textContent = m.title || '';
      countEl.textContent = `${m.players.length} ${m.players.length === 1 ? 'person' : 'people'} joined`;
      playersEl.replaceChildren(...m.players.map(p => h('span', { class: 'player' + (p.online ? '' : ' off') }, p.name,
        h('button', { 'aria-label': 'Remove ' + p.name, title: 'Remove', onclick: () => { if (confirm(`Remove ${p.name}? Their votes are removed too.`)) conn.send({ type: 'kick', playerId: p.id }); } }, '✕'))));
      if (!m.players.length) playersEl.append(h('span', { class: 'muted small' }, 'Waiting for people to join…'));
      pollsEl.replaceChildren(...m.polls.slice().reverse().map(p => pollCard(p, { host: true })));
    } else if (m.type === 'error') { formErr.textContent = m.error; }
    else if (m.type === 'fatal' || m.type === 'ended') {
      conn.stop(); store.del('gv:host:' + code);
      history.replaceState(null, '', '/'); homeView('', m.error || m.reason);
    }
  });

  const copyBtn = h('button', { onclick: async () => { try { await navigator.clipboard.writeText(joinUrl(code)); toast('Link copied'); } catch { toast(joinUrl(code)); } } }, 'Copy join link');
  $app.append(
    h('div', { class: 'row spread' }, h('button', { class: 'link', onclick: () => go('/') }, '← Home'), statusLine()),
    h('section', { class: 'card', style: 'text-align:center' },
      titleEl,
      h('p', { class: 'muted', style: 'margin:8px 0 0' }, 'Go to ', h('strong', {}, location.host), ' and enter'),
      h('div', { class: 'joincode', 'aria-label': 'Room code ' + code.split('').join(' ') }, code),
      h('div', { class: 'row', style: 'justify-content:center' }, copyBtn,
        h('button', { class: 'danger', onclick: () => { if (confirm('End this session for everyone?')) conn.send({ type: 'end' }); } }, 'End session'))),
    h('section', { class: 'card' }, countEl, playersEl),
    form, pollsEl);
}

// ---------- player ----------
function playerView(code) {
  $app.replaceChildren();
  const key = 'gv:player:' + code;
  const nameEl = h('span');
  const titleEl = h('h1');
  const mainEl = h('div');
  const pastEl = h('div');

  connect(() => {
    const tok = store.get(key);
    return { type: 'join', code, playerToken: tok && tok !== 'pending' ? tok : null, name: sessionStorage.getItem('gv:pendingName') || '' };
  }, m => {
    if (m.type === 'joined') { store.set(key, m.playerToken); sessionStorage.removeItem('gv:pendingName'); }
    else if (m.type === 'state') {
      titleEl.textContent = m.title || 'Room ' + code;
      nameEl.textContent = m.me ? `You’re ${m.me.name} · ${m.playerCount} here` : '';
      const vote = pollId => i => conn.send({ type: 'vote', pollId, option: i });
      const open = m.polls.filter(p => p.open).reverse();
      const latestClosed = m.polls.filter(p => !p.open).slice(-1);
      const current = open.length ? open : latestClosed;
      mainEl.replaceChildren(...(current.length
        ? current.map(p => pollCard(p, { onVote: vote(p.id) }))
        : [h('section', { class: 'card', style: 'text-align:center' }, h('p', { class: 'big-q' }, 'You’re in!'), h('p', { class: 'muted' }, 'Waiting for the host to start a poll…'))]));
      const past = m.polls.filter(p => !current.includes(p)).reverse();
      pastEl.replaceChildren(...(past.length ? [h('h2', { style: 'margin-top:24px' }, 'Earlier polls'), ...past.map(p => pollCard(p, {}))] : []));
    } else if (m.type === 'fatal' || m.type === 'ended') {
      conn.stop(); store.del(key);
      history.replaceState(null, '', m.needName ? '/' + code : '/');
      homeView(m.needName ? code : '', m.error || m.reason);
    }
  });

  $app.append(
    h('div', { class: 'row spread' }, h('span', { class: 'small muted' }, 'Room ', h('strong', {}, code)), statusLine()),
    titleEl, h('p', { class: 'muted' }, nameEl),
    mainEl, pastEl,
    h('p', { style: 'margin-top:24px' }, h('button', { class: 'link danger', onclick: () => { if (confirm('Leave this session?')) conn.send({ type: 'leave' }); } }, 'Leave session')));
}

route();
