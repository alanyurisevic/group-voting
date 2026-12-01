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
  keys() { try { return Object.keys(localStorage); } catch { return []; } },
};
function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, 3000);
}
const joinUrl = code => location.origin + '/' + code;
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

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
    send: m => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); else toast('Reconnecting. Try again in a moment.'); },
    stop: () => { stopped = true; ws && ws.close(); },
    onStatus: cb => { statusCb = cb; },
  };
  return conn;
}

// ---------- routing ----------
function route() {
  const params = new URLSearchParams(location.search);
  const hostCode = (params.get('host') || '').toUpperCase();
  const pathCode = location.pathname.slice(1).toUpperCase();
  if (hostCode && store.get('gv:host:' + hostCode)) return hostView(hostCode);
  if (/^[A-Z]{4}$/.test(pathCode)) {
    if (store.get('gv:player:' + pathCode)) return playerView(pathCode);
    return homeView(pathCode);
  }
  homeView('');
}
window.addEventListener('popstate', route);
function go(url) { history.pushState(null, '', url); route(); }

// ---------- shell ----------
function shell(right, ...content) {
  const brand = h('a', { class: 'brand', href: '/', onclick: e => { e.preventDefault(); go('/'); } },
    h('span', { class: 'mark', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')), 'Group Vote');
  $app.replaceChildren(
    h('header', { class: 'topbar' }, h('div', { class: 'wrap' }, brand, right || h('span'))),
    h('main', { class: 'page', id: 'top' }, h('div', { class: 'wrap' }, ...content)));
}
function connBadge() {
  const el = h('span', { class: 'conn', role: 'status' }, 'Live');
  conn.onStatus(ok => { el.classList.toggle('off', !ok); el.textContent = ok ? 'Live' : 'Reconnecting…'; });
  return el;
}

// ---------- home ----------
let firstPaint = true;
async function homeView(prefill, errorMsg) {
  if (conn) { conn.stop(); conn = null; }
  let hostCodeRequired = true;
  const cfg = fetch('/api/config').then(r => r.json()).catch(() => null);

  const codeIn = h('input', { type: 'text', class: 'code-input', id: 'join-code', maxlength: 4, autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', placeholder: 'ABCD', value: prefill, 'aria-label': 'Room code' });
  codeIn.addEventListener('input', () => { codeIn.value = codeIn.value.toUpperCase().replace(/[^A-Z]/g, ''); if (codeIn.value.length === 4 && !nameIn.value) nameIn.focus(); });
  const nameIn = h('input', { type: 'text', id: 'join-name', maxlength: 24, autocomplete: 'nickname', placeholder: 'What should we call you?' });
  const joinErr = h('p', { class: 'err', role: 'alert' }, errorMsg || '');
  const joinForm = h('form', { class: 'card', onsubmit: e => {
      e.preventDefault();
      const code = codeIn.value.trim().toUpperCase();
      if (!/^[A-Z]{4}$/.test(code)) { joinErr.textContent = 'Room codes are 4 letters.'; codeIn.focus(); return; }
      if (!nameIn.value.trim()) { joinErr.textContent = 'Add your name so the host knows who joined.'; nameIn.focus(); return; }
      sessionStorage.setItem('gv:pendingName', nameIn.value.trim());
      store.set('gv:player:' + code, 'pending');
      go('/' + code);
    } },
    h('h2', {}, 'Join a room'),
    h('p', { class: 'sub' }, 'Type the code on the host’s screen.'),
    h('label', { class: 'field' }, h('span', {}, 'Room code'), codeIn),
    h('label', { class: 'field' }, h('span', {}, 'Your name'), nameIn),
    joinErr,
    h('button', { class: 'btn btn--primary btn--block', type: 'submit', style: 'margin-top:24px' }, 'Join the room'));

  const hcIn = h('input', { type: 'password', id: 'host-code', autocomplete: 'off', placeholder: 'From the organizer' });
  const titleIn = h('input', { type: 'text', id: 'host-title', maxlength: 80, placeholder: 'Friday team lunch' });
  const hostErr = h('p', { class: 'err', role: 'alert' });
  const hostBtn = h('button', { class: 'btn btn--block', type: 'submit', style: 'margin-top:24px' }, 'Open a room');
  const hcField = h('label', { class: 'field' }, h('span', {}, 'Host code'), hcIn);
  const hostForm = h('form', { class: 'card', onsubmit: async e => {
      e.preventDefault(); hostErr.textContent = ''; hostBtn.disabled = true;
      try {
        const r = await fetch('/api/sessions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ hostCode: hcIn.value, title: titleIn.value }) });
        const j = await r.json();
        if (!r.ok) { hostErr.textContent = j.error || 'Could not open a room.'; return; }
        store.set('gv:host:' + j.code, j.hostToken);
        go('/?host=' + j.code);
      } catch { hostErr.textContent = 'Could not reach the server.'; }
      finally { hostBtn.disabled = false; }
    } },
    h('h2', {}, 'Host a room'),
    h('p', { class: 'sub' }, 'Get a code, ask the questions, watch the votes land.'),
    h('label', { class: 'field' }, h('span', {}, 'Room name (optional)'), titleIn),
    hcField,
    hostErr, hostBtn);

  const mine = store.keys().filter(k => k.startsWith('gv:host:')).map(k => k.slice(8));
  const hero = h('section', { class: 'hero' + (firstPaint ? ' enter' : '') },
    h('h1', {}, 'Live polls for your group, one room code away.'),
    h('p', { class: 'lead' }, 'The host opens a room and gets a 4-letter code. Everyone else types it on their phone and votes. No app or account needed.'));
  firstPaint = false;
  shell(null, hero,
    h('div', { class: 'home-grid' }, joinForm, hostForm),
    mine.length ? h('div', { class: 'yours' }, h('span', { class: 'label' }, 'Your open rooms'),
      mine.map(c => h('button', { class: 'btn chip', onclick: () => go('/?host=' + c) }, c))) : null);
  (prefill ? nameIn : codeIn).focus({ preventScroll: true });
  const c = await cfg;
  if (c) { hostCodeRequired = c.hostCodeRequired; if (!hostCodeRequired) hcField.remove(); }
}

// ---------- bar chart ----------
// Remembers each poll's last bar sizes so new votes animate from where they were.
const lastSizes = new Map();
function barChart(poll, { big } = {}) {
  const { options, counts, total } = poll;
  const max = Math.max(...counts);
  const prev = lastSizes.get(poll.id) || options.map(() => 0);
  const next = counts.map(n => (max ? n / max : 0));
  lastSizes.set(poll.id, next);
  const cols = options.map((o, i) => {
    const n = counts[i];
    const pct = total ? Math.round(100 * n / total) : 0;
    const lead = max > 0 && n === max;
    const fill = h('div', { class: 'bar-fill', style: `height:${prev[i] * 100}%;--w:${prev[i] * 100}%` },
      h('span', { class: 'bar-val' }, h('b', {}, String(n)), h('span', {}, pct + '%')));
    return h('div', { class: 'bar-col' + (lead ? ' is-lead' : '') + (n === 0 ? ' zero' : ''), title: `${o}: ${plural(n, 'vote', 'votes')} (${pct}%)` },
      h('div', { class: 'bar-track' }, fill),
      h('div', { class: 'bar-lbl' }, o,
        poll.myVote === i ? h('span', { class: 'bar-tag' }, 'Your vote') : null,
        lead && !poll.open && poll.myVote !== i ? h('span', { class: 'bar-tag is-lead' }, counts.filter(c => c === max).length > 1 ? 'Tied' : 'Winner') : null));
  });
  requestAnimationFrame(() => requestAnimationFrame(() => {
    cols.forEach((c, i) => { const f = c.querySelector('.bar-fill'); f.style.height = next[i] * 100 + '%'; f.style.setProperty('--w', next[i] * 100 + '%'); });
  }));
  const table = h('table', { class: 'sr-only' },
    h('caption', {}, 'Results'),
    h('thead', {}, h('tr', {}, h('th', {}, 'Option'), h('th', {}, 'Votes'), h('th', {}, 'Share'))),
    h('tbody', {}, options.map((o, i) => h('tr', {}, h('td', {}, o), h('td', {}, String(counts[i])), h('td', {}, (total ? Math.round(100 * counts[i] / total) : 0) + '%')))));
  return h('figure', { class: 'chart' + (big ? ' big' : '') + (options.length > 4 ? ' many' : ''), style: 'margin-left:0;margin-right:0;margin-bottom:0' },
    h('div', { class: 'bars', 'aria-hidden': 'true' }, cols), table);
}

function statusPill(p) {
  return h('span', { class: 'status' + (p.open ? ' live' : ' closed') }, p.open ? 'Voting open' : 'Voting closed');
}

// ---------- host ----------
function hostView(code) {
  const token = store.get('gv:host:' + code);
  const titleEl = h('p', { class: 'label' });
  const peopleEl = h('div', { class: 'people' });
  const countEl = h('h2', {});
  const currentEl = h('div');
  const pastEl = h('div');

  const qIn = h('input', { type: 'text', id: 'poll-q', maxlength: 200, placeholder: 'Where should we eat?' });
  const optsBox = h('div');
  const addOpt = (val = '') => {
    if (optsBox.children.length >= 8) { toast('Polls can have up to 8 options.'); return null; }
    const inp = h('input', { type: 'text', maxlength: 80, placeholder: 'Option ' + (optsBox.children.length + 1), value: val, 'aria-label': 'Option ' + (optsBox.children.length + 1) });
    const row = h('div', { class: 'optrow' }, inp,
      h('button', { type: 'button', class: 'btn icon-btn', 'aria-label': 'Remove this option', onclick: () => { if (optsBox.children.length > 2) row.remove(); else inp.value = ''; } }, '✕'));
    optsBox.append(row);
    return inp;
  };
  addOpt(); addOpt();
  const liveIn = h('input', { type: 'checkbox', id: 'poll-live' });
  const formErr = h('p', { class: 'err', role: 'alert' });
  const form = h('form', { class: 'card', onsubmit: e => {
      e.preventDefault(); formErr.textContent = '';
      const options = [...optsBox.querySelectorAll('input')].map(i => i.value.trim()).filter(Boolean);
      if (!qIn.value.trim()) { formErr.textContent = 'Write a question first.'; qIn.focus(); return; }
      if (options.length < 2) { formErr.textContent = 'Add at least two options.'; return; }
      conn.send({ type: 'createPoll', question: qIn.value, options, showLive: liveIn.checked });
      qIn.value = ''; optsBox.replaceChildren(); addOpt(); addOpt();
    } },
    h('h2', { style: 'margin-bottom:20px' }, 'Ask a question'),
    h('label', { class: 'field' }, h('span', {}, 'Question'), qIn),
    h('div', { class: 'field' }, h('span', {}, 'Options'), optsBox),
    h('button', { type: 'button', class: 'btn btn--quiet', style: 'margin-top:8px', onclick: () => { const i = addOpt(); i && i.focus(); } }, '+ Add an option'),
    h('label', { class: 'toggle', style: 'margin-top:12px' }, liveIn, 'Show results to voters while voting is open'),
    formErr,
    h('div', { class: 'form-foot' },
      h('p', { class: 'small muted' }, 'Starting a poll closes the one before it.'),
      h('button', { class: 'btn btn--primary', type: 'submit' }, 'Start the poll')));

  const pollCard = (p, isCurrent) => h('article', { class: 'card poll' + (isCurrent ? '' : ' past') },
    h('div', { class: 'poll-head' }, statusPill(p), h('span', { class: 'label' }, plural(p.total, 'vote', 'votes'))),
    h('p', { class: 'question' }, p.question),
    barChart(p, { big: isCurrent }),
    h('div', { class: 'poll-tools' },
      h('button', { class: 'btn' + (p.open ? ' btn--primary' : ''), onclick: () => conn.send({ type: 'setOpen', pollId: p.id, open: !p.open }) }, p.open ? 'Close voting' : 'Reopen voting'),
      h('label', { class: 'toggle' },
        h('input', { type: 'checkbox', checked: p.showLive, onchange: e => conn.send({ type: 'setShowLive', pollId: p.id, showLive: e.target.checked }) }),
        'Voters see live results'),
      h('span', { class: 'spacer' }),
      h('button', { class: 'btn btn--quiet btn--danger', onclick: () => { if (confirm('Delete this poll and its votes?')) conn.send({ type: 'deletePoll', pollId: p.id }); } }, 'Delete')));

  connect(() => ({ type: 'host', code, hostToken: token }), m => {
    if (m.type === 'state') {
      titleEl.textContent = m.title || 'Your room';
      countEl.textContent = plural(m.players.length, 'person here', 'people here');
      peopleEl.replaceChildren(...(m.players.length
        ? m.players.map(p => h('span', { class: 'person' + (p.online ? '' : ' off') }, h('span', { class: 'dot', 'aria-hidden': 'true' }), p.name,
            h('button', { 'aria-label': 'Remove ' + p.name, title: 'Remove', onclick: () => { if (confirm(`Remove ${p.name}? Their votes go too.`)) conn.send({ type: 'kick', playerId: p.id }); } }, '✕')))
        : [h('p', { class: 'muted small' }, 'Nobody yet. Share the code and names will pop up here.')]));
      const polls = m.polls.slice().reverse();
      const cur = polls.find(p => p.open) || polls[0];
      currentEl.replaceChildren(...(cur ? [pollCard(cur, true)] : []));
      const rest = polls.filter(p => p !== cur);
      pastEl.replaceChildren(...(rest.length ? [h('h2', { class: 'section-label' }, 'Earlier polls'), ...rest.map(p => pollCard(p, false))] : []));
    } else if (m.type === 'error') { formErr.textContent = m.error; toast(m.error); }
    else if (m.type === 'fatal' || m.type === 'ended') {
      conn.stop(); store.del('gv:host:' + code);
      history.replaceState(null, '', '/'); homeView('', m.error || m.reason);
    }
  });

  const copyBtn = h('button', { class: 'btn', onclick: async () => { try { await navigator.clipboard.writeText(joinUrl(code)); toast('Join link copied'); } catch { toast(joinUrl(code)); } } }, 'Copy the link');
  const endBtn = h('button', { class: 'btn btn--quiet btn--danger', onclick: () => { if (confirm('End this room for everyone?')) conn.send({ type: 'end' }); } }, 'End the room');
  shell(connBadge(),
    h('div', { class: 'host-grid' },
      h('aside', { class: 'stack' },
        h('section', { class: 'card roomcard' },
          titleEl,
          h('div', { class: 'joincode', 'aria-label': 'Room code ' + code.split('').join(' ') }, code),
          h('p', { class: 'url' }, 'Join at ', h('strong', {}, location.host)),
          h('div', { class: 'btn-row' }, copyBtn, endBtn)),
        h('section', { class: 'card' }, countEl, peopleEl)),
      h('div', {}, currentEl, h('div', { style: 'margin-top:24px' }, form), pastEl)));
}

// ---------- player ----------
function playerView(code) {
  const key = 'gv:player:' + code;
  const titleEl = h('h1', { style: 'font-size:clamp(30px,4vw + 14px,44px)' });
  const meEl = h('p', { class: 'muted', style: 'margin-top:8px' });
  const mainEl = h('div', { style: 'margin-top:24px' });
  const pastEl = h('div');
  const vote = (pollId, i) => conn.send({ type: 'vote', pollId, option: i });

  const pollCard = (p, isCurrent) => {
    const showChart = p.counts != null;
    return h('article', { class: 'card poll' + (isCurrent ? '' : ' past') },
      h('div', { class: 'poll-head' }, statusPill(p), showChart ? h('span', { class: 'label' }, plural(p.total, 'vote', 'votes')) : null),
      h('p', { class: 'question' }, p.question),
      p.open ? h('div', { class: 'choices', role: 'group', 'aria-label': 'Options' }, p.options.map((o, i) =>
        h('button', { class: 'choice' + (p.myVote === i ? ' mine' : ''), 'aria-pressed': String(p.myVote === i), onclick: () => vote(p.id, i) },
          h('span', { class: 'tick', 'aria-hidden': 'true' }), o))) : null,
      showChart ? barChart(p) : null,
      p.open ? h('p', { class: 'hint' }, p.myVote == null ? 'Tap an option to vote. You can change it until voting closes.'
        : showChart ? 'Vote saved. You can still change it.' : 'Vote saved. Results appear when the host closes voting.') : null);
  };

  connect(() => {
    const tok = store.get(key);
    return { type: 'join', code, playerToken: tok && tok !== 'pending' ? tok : null, name: sessionStorage.getItem('gv:pendingName') || '' };
  }, m => {
    if (m.type === 'joined') { store.set(key, m.playerToken); sessionStorage.removeItem('gv:pendingName'); }
    else if (m.type === 'state') {
      titleEl.textContent = m.title || 'Room ' + code;
      meEl.textContent = m.me ? `You’re in as ${m.me.name}, with ${plural(m.playerCount - 1, 'other person', 'other people')}.` : '';
      const open = m.polls.filter(p => p.open).reverse();
      const current = open.length ? open : m.polls.filter(p => !p.open).slice(-1);
      mainEl.replaceChildren(...(current.length ? current.map(p => pollCard(p, true))
        : [h('section', { class: 'card waiting' }, h('div', { class: 'pulse-dots', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')),
            h('h2', {}, 'You’re in.'), h('p', { class: 'muted', style: 'margin-top:8px' }, 'The first question shows up here as soon as the host asks it.'))]));
      const past = m.polls.filter(p => !current.includes(p)).reverse();
      pastEl.replaceChildren(...(past.length ? [h('h2', { class: 'section-label' }, 'Earlier polls'), ...past.map(p => pollCard(p, false))] : []));
    } else if (m.type === 'fatal' || m.type === 'ended') {
      conn.stop(); store.del(key);
      history.replaceState(null, '', m.needName ? '/' + code : '/');
      homeView(m.needName ? code : '', m.error || m.reason);
    }
  });

  shell(connBadge(),
    h('div', { class: 'narrow' },
      h('div', { class: 'player-head' }, h('span', { class: 'room-pill' }, code),
        h('button', { class: 'btn btn--quiet btn--danger', onclick: () => { if (confirm('Leave this room?')) conn.send({ type: 'leave' }); } }, 'Leave')),
      titleEl, meEl, mainEl, pastEl));
}

route();
