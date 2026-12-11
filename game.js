import { createSync } from './sync.js';
import {
  POINTS, MIN_PLAYERS, MAX_PLAYERS, MAX_ANSWER,
  norm, tidy, buildOptions, scoreRound, pickQuote, makeCode,
} from './logic.js';

// ---------------------------------------------------------------- state

const S = {
  view: 'home',          // home | host | join | room | offline
  sync: undefined,       // undefined = loading, null = not configured
  syncError: null,
  code: null,
  meta: null, pub: null, players: null, mySub: null,
  subs: null, hp: null,  // host only
  seen: false,           // my player record has been seen in this room
  loaded: {},            // which room paths have delivered their first value
  note: '',              // one-line message shown at the top
  busy: false,
  draft: {},             // text typed into inputs, by key
  confirm: null,         // key of a button waiting for its second tap
};
let unsubs = [];
let quotesCache = null;
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
};

// Where this device remembers its room. Test tabs share one browser, so in
// mock mode each tab keeps its own.
const roomKey = () => (S.sync && S.sync.mock ? 'hap.room.' + S.sync.uid : 'hap.room');
const isHost = () => !!(S.meta && S.sync && S.meta.hostUid === S.sync.uid);
const path = sub => `rooms/${S.code}/${sub}`;
const roster = () => (S.pub && S.pub.roster) || {};
const nameOf = uid => roster()[uid] || (S.players && S.players[uid] && S.players[uid].name) || 'Someone';

async function loadQuotes() {
  if (!quotesCache) {
    const res = await fetch('quotes.json');
    if (!res.ok) throw oops('Could not load the sayings.');
    quotesCache = await res.json();
  }
  return quotesCache;
}

// ---------------------------------------------------------------- tiny DOM helper

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v === null || v === undefined) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid === null || kid === undefined || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

function input(key, attrs) {
  return h('input', {
    'data-k': key, value: S.draft[key] || '', autocomplete: 'off',
    oninput: e => { S.draft[key] = e.target.value; },
    ...attrs,
  });
}

// A button that asks for a second tap before doing something hard to undo.
function confirmButton(key, label, sure, fn, cls = 'ghost') {
  const armed = S.confirm === key;
  return h('button', {
    class: cls + (armed ? ' danger' : ''), type: 'button',
    onclick: () => {
      if (armed) { S.confirm = null; fn(); } else { S.confirm = key; render(); }
    },
  }, armed ? sure : label);
}

// An error the player is meant to read (not a bug).
function oops(message) { const e = new Error(message); e.expected = true; return e; }

function act(fn) {
  return async e => {
    if (e && e.preventDefault) e.preventDefault();
    if (S.busy) return;
    S.busy = true; S.note = ''; S.confirm = null; render();
    try { await fn(e); } catch (err) {
      if (!err.expected) console.error(err);
      S.note = err.message || 'Something went wrong.';
    }
    S.busy = false; render();
  };
}

// ---------------------------------------------------------------- room plumbing

function leaveRoomLocal(note) {
  unsubs.forEach(u => u()); unsubs = [];
  Object.assign(S, { code: null, meta: null, pub: null, players: null, mySub: null, subs: null, hp: null, seen: false, loaded: {}, view: 'home', note: note || '' });
  store.del(roomKey());
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
}

async function enterRoom(code) {
  unsubs.forEach(u => u()); unsubs = [];
  const meta = await S.sync.get(`rooms/${code}/meta`);
  if (!meta) throw oops(`No game found with code ${code}.`);
  Object.assign(S, { code, meta, view: 'room', seen: false, loaded: {}, pub: null, players: null, mySub: null, subs: null, hp: null });
  store.set(roomKey(), code);
  const fail = () => { S.note = 'Lost access to the game. Check your connection and reload.'; render(); };
  const sub = (p, key) => unsubs.push(S.sync.on(path(p), v => { S[key] = v; S.loaded[key] = true; changed(); }, fail));
  sub('meta', 'meta');
  sub('public', 'pub');
  sub('players', 'players');
  sub('subs/' + S.sync.uid, 'mySub');
  if (isHost()) { sub('subs', 'subs'); sub('hostPrivate', 'hp'); }
}

function changed() {
  if (S.view === 'room') {
    if (!S.meta) { leaveRoomLocal('That game has been closed.'); render(); return; }
    if (S.loaded.players) {
      if (S.players && S.players[S.sync.uid]) S.seen = true;
      else if (S.seen) { leaveRoomLocal('You were removed from the game.'); render(); return; }
    }
    if (isHost()) hostTick();
  }
  render();
}

// ---------------------------------------------------------------- joining and hosting

const cleanName = s => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 20);

async function createRoom(mode) {
  const name = cleanName(S.draft.name);
  if (!name) throw oops('Type your name first.');
  let code;
  for (let i = 0; i < 20; i++) {
    code = makeCode();
    if (!(await S.sync.get(`rooms/${code}/meta`))) break;
    code = null;
  }
  if (!code) throw oops('Could not find a free room code. Try again.');
  const uid = S.sync.uid;
  await S.sync.set(`rooms/${code}/meta`, { hostUid: uid, mode, createdAt: Date.now() });
  await S.sync.set(`rooms/${code}/public`, { phase: 'lobby', mode, round: 0 });
  await S.sync.set(`rooms/${code}/players/${uid}`, { name, joinedAt: Date.now() });
  store.set('hap.name', name);
  await enterRoom(code);
}

async function joinRoom() {
  const code = String(S.draft.code || '').toUpperCase().replace(/[^A-Z]/g, '');
  const name = cleanName(S.draft.name);
  if (code.length !== 4) throw oops('The room code is 4 letters.');
  if (!name) throw oops('Type your name first.');
  const meta = await S.sync.get(`rooms/${code}/meta`);
  if (!meta) throw oops(`No game found with code ${code}.`);
  const players = (await S.sync.get(`rooms/${code}/players`)) || {};
  const uid = S.sync.uid;
  if (!players[uid]) {
    if (Object.keys(players).length >= MAX_PLAYERS) throw oops(`That game is full (${MAX_PLAYERS} players).`);
    const taken = Object.values(players).some(p => norm(p.name) === norm(name));
    if (taken) throw oops('Someone in that game already has this name.');
  }
  await S.sync.set(`rooms/${code}/players/${uid}`, { name, joinedAt: (players[uid] && players[uid].joinedAt) || Date.now() });
  store.set('hap.name', name);
  await enterRoom(code);
}

async function leaveGame() {
  const p = path('players/' + S.sync.uid);
  leaveRoomLocal('');
  try { await S.sync.remove(p); } catch { /* already gone */ }
}

// ---------------------------------------------------------------- player actions

async function submitAnswer() {
  const text = String(S.draft.answer || '').replace(/\s+/g, ' ').trim().slice(0, MAX_ANSWER);
  if (!tidy(text)) throw oops('Write an ending first.');
  await S.sync.set(path('subs/' + S.sync.uid), { rid: S.pub.rid, answer: text });
}

async function castVote(id) {
  await S.sync.update(path('subs/' + S.sync.uid), { rid: S.pub.rid, vote: id });
}

// ---------------------------------------------------------------- host engine
// The host's device is the referee: it draws the saying, mixes the endings,
// counts the votes and writes the scores. Everything it needs is stored in the
// room, so the host can reload the page and carry on.

function currentPlayers() {
  return Object.entries(S.players || {})
    .sort((a, b) => (a[1].joinedAt || 0) - (b[1].joinedAt || 0))
    .slice(0, MAX_PLAYERS);
}

async function startRound(isSkip) {
  const quotes = await loadQuotes();
  const entries = currentPlayers();
  if (entries.length < MIN_PLAYERS) throw oops(`You need at least ${MIN_PLAYERS} players.`);
  const used = (S.hp && S.hp.used) || [];
  const { quote, reset } = pickQuote(quotes, used);
  const ros = {}, scores = {};
  for (const [uid, p] of entries) { ros[uid] = p.name; scores[uid] = (S.pub.scores && S.pub.scores[uid]) || 0; }
  await S.sync.set(path('hostPrivate'), {
    quoteId: quote.id, second: quote.second, note: quote.note || null,
    used: [...(reset ? [] : used), quote.id],
  });
  await S.sync.set(path('public'), {
    phase: 'write', mode: S.meta.mode,
    round: (S.pub.round || 0) + (isSkip ? 0 : 1),
    rid: Math.random().toString(36).slice(2, 10),
    prompt: { origin: quote.origin, first: quote.first },
    roster: ros, scores,
  });
}

function roundSubs() {
  const out = {};
  for (const uid of Object.keys(roster())) {
    const s = S.subs && S.subs[uid];
    if (s && s.rid === S.pub.rid) out[uid] = s;
  }
  return out;
}

const sameKeys = (a, b) => Object.keys(a || {}).sort().join() === Object.keys(b || {}).sort().join();

async function toVote() {
  const answers = {};
  for (const [uid, s] of Object.entries(roundSubs())) if (s.answer) answers[uid] = s.answer;
  const { options, matched } = buildOptions(S.hp.second, answers);
  await S.sync.update(path('hostPrivate'), { options, matched, hvotes: null });
  const patch = {
    phase: 'vote',
    matched: Object.fromEntries(matched.map(u => [u, true])),
    optionCount: options.length,
    voted: null,
  };
  if (S.meta.mode === 'online') patch.options = options.map(o => ({ id: o.id, text: o.text }));
  await S.sync.update(path('public'), patch);
}

function collectVotes() {
  if (S.meta.mode === 'hybrid') return { ...((S.hp && S.hp.hvotes) || {}) };
  const votes = {};
  for (const [uid, s] of Object.entries(roundSubs())) if (s.vote) votes[uid] = s.vote;
  return votes;
}

const eligibleVoters = () => Object.keys(roster()).filter(u => !(S.pub.matched && S.pub.matched[u]));

async function reveal() {
  const options = (S.hp.options || []).map(o => ({ ...o, authors: o.authors || [] }));
  const matched = S.hp.matched || [];
  const { gains, voters } = scoreRound(options, matched, collectVotes());
  const scores = { ...(S.pub.scores || {}) };
  for (const [uid, n] of Object.entries(gains)) if (uid in roster()) scores[uid] = (scores[uid] || 0) + n;
  await S.sync.update(path('public'), {
    phase: 'reveal', scores,
    reveal: {
      second: S.hp.second, note: S.hp.note || null, gains, matched,
      options: options.map(o => ({ id: o.id, text: o.text, real: o.real, authors: o.authors, voters: voters[o.id] || [] })),
    },
  });
}

async function endGame() { await S.sync.update(path('public'), { phase: 'ended' }); }

async function newGame() {
  await S.sync.set(path('public'), { phase: 'lobby', mode: S.meta.mode, round: 0 });
}

async function kick(uid) {
  await S.sync.remove(path('players/' + uid));
  if (S.pub && S.pub.roster && S.pub.roster[uid] && ['write', 'vote'].includes(S.pub.phase)) {
    await S.sync.update(path('public'), { ['roster/' + uid]: null });
  }
}

// Runs after every change. Does at most one automatic step at a time.
let ticking = false, tickAgain = false;
async function hostTick() {
  tickAgain = true;
  if (ticking) return;
  ticking = true;
  try {
    while (tickAgain) {
      tickAgain = false;
      const p = S.pub;
      if (!p || !isHost() || !S.loaded.subs || !S.loaded.hp) break;
      const ids = Object.keys(roster());
      if (p.phase === 'write' && S.hp && ids.length) {
        const done = {};
        for (const [uid, s] of Object.entries(roundSubs())) if (s.answer) done[uid] = true;
        if (!sameKeys(done, p.submitted)) { await S.sync.set(path('public/submitted'), done); tickAgain = true; }
        else if (ids.every(u => done[u])) { await toVote(); tickAgain = true; }
      } else if (p.phase === 'vote' && p.mode === 'online' && S.hp && S.hp.options) {
        const done = {};
        for (const [uid, s] of Object.entries(roundSubs())) if (s.vote) done[uid] = true;
        const need = eligibleVoters();
        if (!sameKeys(done, p.voted)) { await S.sync.set(path('public/voted'), done); tickAgain = true; }
        else if (need.every(u => done[u])) { await reveal(); tickAgain = true; }
      }
    }
  } catch (err) {
    console.error(err); S.note = err.message || 'Something went wrong.'; render();
  } finally { ticking = false; }
}

// ---------------------------------------------------------------- views: shared pieces

function promptCard(origin, first, second, note) {
  return h('section', { class: 'card saying' },
    h('div', { class: 'origin' }, origin, ' saying'),
    h('p', { class: 'quote' }, '“', first, second ? [' ', h('mark', {}, second)] : ' …', '”'),
    note && h('p', { class: 'hint' }, note));
}

function chips(ids, doneMap, label) {
  return h('div', { class: 'chips', 'aria-label': label },
    ids.map(u => h('span', { class: 'chip' + (doneMap && doneMap[u] ? ' done' : '') },
      nameOf(u), u === S.sync.uid ? ' (you)' : '', doneMap && doneMap[u] ? ' ✓' : '')));
}

function scoreboard(scores, gains, title) {
  const rows = Object.entries(scores || {}).sort((a, b) => b[1] - a[1] || nameOf(a[0]).localeCompare(nameOf(b[0])));
  return h('section', { class: 'card' },
    h('h2', {}, title || 'Scores'),
    h('ol', { class: 'scores' }, rows.map(([uid, n]) => h('li', { class: S.sync && uid === S.sync.uid ? 'me' : '' },
      h('span', { class: 'who' }, nameOf(uid)),
      gains && gains[uid] ? h('span', { class: 'gain' }, '+' + gains[uid]) : null,
      h('span', { class: 'pts' }, n)))));
}

function howTo() {
  return h('details', { class: 'card how' },
    h('summary', {}, 'How to play'),
    h('ol', {},
      h('li', {}, 'Everyone sees the first half of a saying from somewhere in the world.'),
      h('li', {}, 'Each player invents a convincing second half.'),
      h('li', {}, 'The invented endings are mixed with the real one. Pick the one you think is real.'),
      h('li', {}, `${POINTS.right} points for picking the real ending. ${POINTS.fooled} point for every player who picks yours.`)),
    h('p', { class: 'hint' }, `${MIN_PLAYERS} to ${MAX_PLAYERS} players. The host ends the game whenever the table has had enough.`));
}

const MODES = {
  online: ['Online', 'Everyone types and votes on their own phone or computer. Works across a room or a video call.'],
  hybrid: ['Hybrid', 'Everyone types on their phone. Only the host sees the mixed endings, reads them aloud and records each spoken vote.'],
  offline: ['Offline', 'One phone, pen and paper. The host reads the saying, collects written endings and keeps score here.'],
};

// ---------------------------------------------------------------- views: home, host, join

function viewHome() {
  return [
    h('section', { class: 'hero' },
      h('h1', {}, 'Half a Proverb'),
      h('p', {}, 'Finish the saying. Fool your friends. Spot the real one.')),
    h('div', { class: 'stack' },
      h('button', { class: 'primary', type: 'button', onclick: () => go('host') }, 'Host a game'),
      h('button', { type: 'button', onclick: () => go('join') }, 'Join a game')),
    howTo(),
  ];
}

function setupNotice() {
  if (S.sync === undefined && !S.syncError) return h('p', { class: 'hint' }, 'Connecting…');
  if (S.syncError) return h('p', { class: 'warn' }, 'Could not connect to the game server. Check your connection and reload. Offline mode still works.');
  if (S.sync === null) return h('p', { class: 'warn' }, 'Online and Hybrid need the one-time Firebase setup described in the README. Offline mode works now.');
  return null;
}

function viewHost() {
  const mode = S.draft.mode || (S.sync ? 'online' : 'offline');
  const needsSync = mode !== 'offline';
  return [
    h('h1', { class: 'small' }, 'Host a game'),
    h('form', { class: 'stack', onsubmit: act(async () => {
      if (mode === 'offline') { offlineOpen(); return; }
      await createRoom(mode);
    }) },
    h('div', { class: 'modes', role: 'radiogroup', 'aria-label': 'Game mode' },
      Object.entries(MODES).map(([k, [title, text]]) => h('button', {
        type: 'button', role: 'radio', 'aria-checked': String(mode === k),
        class: 'mode' + (mode === k ? ' on' : ''),
        onclick: () => { S.draft.mode = k; render(); },
      }, h('strong', {}, title), h('span', {}, text)))),
    needsSync && setupNotice(),
    needsSync && h('label', {}, 'Your name', input('name', { maxlength: 20, placeholder: 'e.g. Rosa', required: true })),
    h('button', { class: 'primary', type: 'submit', disabled: S.busy || (needsSync && !S.sync) },
      mode === 'offline' ? 'Set up players' : 'Create room')),
    h('button', { class: 'ghost', type: 'button', onclick: () => go('home') }, 'Back'),
  ];
}

function viewJoin() {
  return [
    h('h1', { class: 'small' }, 'Join a game'),
    setupNotice(),
    h('form', { class: 'stack', onsubmit: act(joinRoom) },
      h('label', {}, 'Room code', input('code', { maxlength: 4, class: 'code-in', placeholder: 'ABCD', autocapitalize: 'characters', required: true })),
      h('label', {}, 'Your name', input('name', { maxlength: 20, placeholder: 'e.g. Rosa', required: true })),
      h('button', { class: 'primary', type: 'submit', disabled: S.busy || !S.sync }, 'Join')),
    h('button', { class: 'ghost', type: 'button', onclick: () => go('home') }, 'Back'),
  ];
}

function go(view) { S.view = view; S.note = ''; S.confirm = null; render(); }

// ---------------------------------------------------------------- views: room

function viewRoom() {
  const p = S.pub;
  const midRound = p && ['write', 'vote', 'reveal'].includes(p.phase);
  if (!p || !S.loaded.players || (midRound && !p.prompt)) return [h('p', { class: 'hint' }, 'Loading the game…')];
  const host = isHost();
  const me = S.sync.uid;
  const inRound = !!roster()[me];
  const top = h('div', { class: 'roombar' },
    h('span', { class: 'code' }, 'Room ', h('b', {}, S.code)),
    h('span', { class: 'tag' }, MODES[p.mode || S.meta.mode][0], p.round ? ` · round ${p.round}` : ''),
    confirmButton('leave', 'Leave', host ? 'Leave and stop hosting?' : 'Leave game?', act(leaveGame), 'ghost small'));
  const body = [];

  if (p.phase === 'lobby') body.push(...lobby(host));
  else if (p.phase === 'ended') body.push(...ended(host));
  else if (!inRound && p.phase !== 'reveal') {
    body.push(promptCard(p.prompt.origin, p.prompt.first),
      h('p', { class: 'hint' }, 'You are in. You will play from the next saying.'));
  } else if (p.phase === 'write') body.push(...writing(host));
  else if (p.phase === 'vote') body.push(...voting(host));
  else if (p.phase === 'reveal') body.push(...revealed(host));
  return [top, ...body];
}

function lobby(host) {
  const entries = currentPlayers();
  const link = location.origin + location.pathname + location.search + '#' + S.code;
  const n = entries.length;
  return [
    h('section', { class: 'card center' },
      h('div', { class: 'hint' }, 'Room code'),
      h('div', { class: 'bigcode' }, S.code),
      h('p', { class: 'link' }, link),
      h('button', { class: 'small', type: 'button', onclick: async e => {
        try { await navigator.clipboard.writeText(link); e.target.textContent = 'Copied'; }
        catch { e.target.textContent = 'Copy the link above'; }
      } }, 'Copy invite link')),
    h('section', { class: 'card' },
      h('h2', {}, `Players (${n})`),
      h('ul', { class: 'players' }, entries.map(([uid, pl]) => h('li', {},
        h('span', {}, pl.name, uid === S.meta.hostUid ? ' · host' : '', uid === S.sync.uid ? ' (you)' : ''),
        host && uid !== S.sync.uid ? h('button', { class: 'ghost small', type: 'button', 'aria-label': 'Remove ' + pl.name, onclick: act(() => kick(uid)) }, 'Remove') : null)))),
    host
      ? h('div', { class: 'stack' },
        h('button', { class: 'primary', type: 'button', disabled: S.busy || n < MIN_PLAYERS, onclick: act(() => startRound(false)) }, 'Start the game'),
        n < MIN_PLAYERS ? h('p', { class: 'hint' }, `Waiting for at least ${MIN_PLAYERS} players.`) : null)
      : h('p', { class: 'hint' }, 'Waiting for the host to start.'),
  ];
}

function writing(host) {
  const p = S.pub;
  const mine = S.mySub && S.mySub.rid === p.rid ? S.mySub.answer : null;
  const ids = Object.keys(roster());
  const count = Object.keys(p.submitted || {}).length;
  if (S.draft.answerRid !== p.rid) { S.draft.answerRid = p.rid; S.draft.answer = mine || ''; }
  return [
    promptCard(p.prompt.origin, p.prompt.first),
    h('form', { class: 'stack', onsubmit: act(submitAnswer) },
      h('label', {}, 'Your ending',
        h('textarea', {
          'data-k': 'answer', rows: 3, maxlength: MAX_ANSWER, placeholder: 'Make it sound real…',
          oninput: e => { S.draft.answer = e.target.value; },
        }, S.draft.answer || '')),
      h('button', { class: 'primary', type: 'submit', disabled: S.busy }, mine ? 'Update my ending' : 'Submit'),
      mine ? h('p', { class: 'ok' }, 'Your ending is in. You can change it until everyone has answered.') : null),
    h('section', { class: 'card' }, h('h2', {}, `Answers in: ${count} of ${ids.length}`), chips(ids, p.submitted, 'Who has answered')),
    host ? h('div', { class: 'stack hostbar' },
      h('button', { type: 'button', disabled: S.busy || count < 1, onclick: act(toVote) }, 'Continue without waiting'),
      h('button', { class: 'ghost', type: 'button', disabled: S.busy, onclick: act(() => startRound(true)) }, 'Skip this saying')) : null,
  ];
}

function voting(host) {
  const p = S.pub, me = S.sync.uid;
  const iMatched = !!(p.matched && p.matched[me]);
  const out = [promptCard(p.prompt.origin, p.prompt.first)];
  const matchedNote = h('p', { class: 'ok' }, `You wrote the real ending. That is ${POINTS.right} points, and you sit this vote out.`);

  if (p.mode === 'hybrid') {
    if (!host) {
      out.push(iMatched ? matchedNote : null,
        h('section', { class: 'card center' },
          h('h2', {}, 'Listen up'),
          h('p', {}, `The host is reading ${p.optionCount || 'the'} endings aloud. Say your vote out loud when asked.`)));
      return out;
    }
    const opts = (S.hp && S.hp.options) || [];
    const hv = (S.hp && S.hp.hvotes) || {};
    const need = eligibleVoters();
    const missing = need.filter(u => !hv[u]).length;
    out.push(
      h('section', { class: 'card' },
        h('h2', {}, 'Read these aloud'),
        h('p', { class: 'hint' }, 'One of them is real. This screen does not tell you which, so you can vote too.'),
        h('ol', { class: 'readlist' }, opts.map(o => h('li', {}, o.text)))),
      h('section', { class: 'card' },
        h('h2', {}, 'Record each vote'),
        Object.keys(roster()).map(u => h('label', { class: 'voterow' },
          h('span', {}, nameOf(u), u === me ? ' (you)' : ''),
          p.matched && p.matched[u]
            ? h('em', {}, 'wrote the real ending')
            : h('select', {
              'data-k': 'hv-' + u,
              onchange: act(e => S.sync.update(path('hostPrivate/hvotes'), { [u]: e.target.value || null })),
            }, h('option', { value: '' }, 'choose…'),
            opts.map((o, i) => h('option', { value: o.id, selected: hv[u] === o.id }, `Ending ${i + 1}`)))))),
      h('button', { class: 'primary', type: 'button', disabled: S.busy, onclick: act(reveal) },
        missing ? `Reveal anyway (${missing} not recorded)` : 'Reveal the real ending'));
    return out;
  }

  const myAnswer = S.mySub && S.mySub.rid === p.rid && S.mySub.answer ? norm(tidy(S.mySub.answer)) : null;
  const myVote = S.mySub && S.mySub.rid === p.rid ? S.mySub.vote : null;
  const need = eligibleVoters();
  if (iMatched) out.push(matchedNote);
  else {
    out.push(h('section', { class: 'card' },
      h('h2', {}, 'Which ending is real?'),
      h('div', { class: 'options', role: 'radiogroup' }, (p.options || []).map(o => {
        const own = myAnswer !== null && norm(o.text) === myAnswer;
        return h('button', {
          type: 'button', role: 'radio', 'aria-checked': String(myVote === o.id),
          class: 'option' + (myVote === o.id ? ' on' : ''), disabled: own || S.busy,
          onclick: act(() => castVote(o.id)),
        }, '… ', o.text, own ? h('span', { class: 'tag' }, 'yours') : null);
      })),
      myVote ? h('p', { class: 'ok' }, 'Vote in. You can change it until everyone has voted.') : null));
  }
  out.push(h('section', { class: 'card' },
    h('h2', {}, `Votes in: ${Object.keys(p.voted || {}).length} of ${need.length}`), chips(need, p.voted, 'Who has voted')));
  if (host) out.push(h('div', { class: 'stack hostbar' },
    h('button', { type: 'button', disabled: S.busy, onclick: act(reveal) }, 'Reveal without waiting')));
  return out;
}

function revealed(host) {
  const p = S.pub, r = p.reveal || {};
  const names = ids => (ids || []).map(nameOf).sort((x, y) => x.localeCompare(y)).join(', ');
  const opts = (r.options || []).slice().sort((a, b) => (b.real ? 1 : 0) - (a.real ? 1 : 0));
  return [
    promptCard(p.prompt.origin, p.prompt.first, r.second, r.note),
    h('section', { class: 'card' },
      h('h2', {}, 'Who wrote what'),
      h('ul', { class: 'reveal' }, opts.map(o => h('li', { class: o.real ? 'real' : '' },
        h('p', { class: 'text' }, '… ', o.text),
        h('p', { class: 'by' }, o.real ? 'The real ending' : 'Written by ' + names(o.authors),
          o.real && (r.matched || []).length ? ` · also written by ${names(r.matched)}` : ''),
        h('p', { class: 'votes' }, (o.voters || []).length ? 'Picked by ' + names(o.voters) : 'Nobody picked this')))) ),
    scoreboard(p.scores, r.gains),
    host
      ? h('div', { class: 'stack hostbar' },
        h('button', { class: 'primary', type: 'button', disabled: S.busy, onclick: act(() => startRound(false)) }, 'Next saying'),
        confirmButton('end', 'End game', 'End the game now?', act(endGame)))
      : h('p', { class: 'hint' }, 'Waiting for the host to continue.'),
  ];
}

function ended(host) {
  const scores = S.pub.scores || {};
  const best = Math.max(0, ...Object.values(scores));
  const winners = Object.keys(scores).filter(u => scores[u] === best);
  return [
    h('section', { class: 'hero' },
      h('h1', {}, winners.length ? winners.map(nameOf).sort((x, y) => x.localeCompare(y)).join(' & ') + (winners.length > 1 ? ' win!' : ' wins!') : 'Game over'),
      h('p', {}, `After ${S.pub.round || 0} ${S.pub.round === 1 ? 'saying' : 'sayings'}.`)),
    scoreboard(scores, null, 'Final scores'),
    host ? h('button', { class: 'primary', type: 'button', disabled: S.busy, onclick: act(newGame) }, 'Play again')
      : h('p', { class: 'hint' }, 'Thanks for playing.'),
  ];
}

// ---------------------------------------------------------------- offline mode (one device, pen and paper)

let O = store.get('hap.offline') || null;
const saveO = () => store.set('hap.offline', O);

function offlineOpen() {
  if (!O) O = { stage: 'setup', players: [], used: [], round: 0, cur: null };
  saveO(); S.view = 'offline';
}

async function offlineNext() {
  const quotes = await loadQuotes();
  const { quote, reset } = pickQuote(quotes, O.used);
  if (reset) O.used = [];
  O.used.push(quote.id);
  O.cur = { q: quote, shown: false, marks: {} };
  O.round += 1; O.stage = 'round'; saveO();
}

function offlineSave() {
  for (const pl of O.players) {
    const m = O.cur.marks[pl.id] || {};
    pl.last = (m.right ? POINTS.right : 0) + (m.votes || 0) * POINTS.fooled;
    pl.score += pl.last;
  }
  O.stage = 'board'; saveO();
}

function viewOffline() {
  const back = h('button', { class: 'ghost', type: 'button', onclick: () => go('home') }, 'Back to start');
  const bar = h('div', { class: 'roombar' }, h('span', { class: 'code' }, 'Offline game'), O.round ? h('span', { class: 'tag' }, 'saying ' + O.round) : null);
  const board = (title, withLast) => h('section', { class: 'card' }, h('h2', {}, title),
    h('ol', { class: 'scores' }, O.players.slice().sort((a, b) => b.score - a.score || a.name.localeCompare(b.name)).map(pl => h('li', {},
      h('span', { class: 'who' }, pl.name), withLast && pl.last ? h('span', { class: 'gain' }, '+' + pl.last) : null, h('span', { class: 'pts' }, pl.score)))));

  if (O.stage === 'setup') {
    const n = O.players.length;
    return [bar,
      h('section', { class: 'card' },
        h('h2', {}, `Players (${n})`),
        h('p', { class: 'hint' }, 'Add everyone who is writing endings. The host reads and keeps score.'),
        h('ul', { class: 'players' }, O.players.map(pl => h('li', {}, h('span', {}, pl.name),
          h('button', { class: 'ghost small', type: 'button', 'aria-label': 'Remove ' + pl.name, onclick: () => { O.players = O.players.filter(x => x.id !== pl.id); saveO(); render(); } }, 'Remove')))),
        n < MAX_PLAYERS ? h('form', { class: 'row', onsubmit: e => {
          e.preventDefault();
          const name = cleanName(S.draft.oname);
          if (!name) return;
          if (O.players.some(x => norm(x.name) === norm(name))) { S.note = 'That name is already in.'; return render(); }
          O.players.push({ id: 'p' + Date.now().toString(36) + n, name, score: 0, last: 0 });
          S.draft.oname = ''; S.note = ''; saveO(); render();
          const el = document.querySelector('[data-k="oname"]'); if (el) el.focus();
        } }, input('oname', { maxlength: 20, placeholder: 'Player name', 'aria-label': 'Player name' }), h('button', { type: 'submit' }, 'Add')) : null),
      h('button', { class: 'primary', type: 'button', disabled: S.busy || n < MIN_PLAYERS, onclick: act(offlineNext) }, 'Start the game'),
      n < MIN_PLAYERS ? h('p', { class: 'hint' }, `Add at least ${MIN_PLAYERS} players.`) : null,
      back];
  }

  if (O.stage === 'round') {
    const c = O.cur, q = c.q;
    const mark = (id, patch) => { c.marks[id] = { ...(c.marks[id] || {}), ...patch }; saveO(); render(); };
    return [bar,
      promptCard(q.origin, q.first),
      h('section', { class: 'card' },
        h('h2', {}, '1. Read it aloud, collect the paper endings'),
        c.shown
          ? [h('p', { class: 'secret' }, '… ', tidy(q.second)), q.note ? h('p', { class: 'hint' }, q.note) : null,
            h('p', { class: 'hint' }, 'Shuffle it in with the paper endings, read them all, then take votes.')]
          : h('button', { type: 'button', onclick: () => { c.shown = true; saveO(); render(); } }, 'Show me the real ending (host only)')),
      h('section', { class: 'card' },
        h('h2', {}, '2. Record the result'),
        h('p', { class: 'hint' }, `${POINTS.right} for picking the real ending, ${POINTS.fooled} for each vote a player's ending got.`),
        O.players.map(pl => {
          const m = c.marks[pl.id] || {};
          return h('div', { class: 'markrow' },
            h('span', { class: 'who' }, pl.name),
            h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!m.right, onchange: e => mark(pl.id, { right: e.target.checked }) }), ' guessed right'),
            h('span', { class: 'stepper' },
              h('button', { type: 'button', 'aria-label': `One fewer vote for ${pl.name}`, disabled: !(m.votes > 0), onclick: () => mark(pl.id, { votes: (m.votes || 0) - 1 }) }, '−'),
              h('span', { 'aria-label': 'votes received' }, (m.votes || 0) + ' fooled'),
              h('button', { type: 'button', 'aria-label': `One more vote for ${pl.name}`, disabled: (m.votes || 0) >= O.players.length - 1, onclick: () => mark(pl.id, { votes: (m.votes || 0) + 1 }) }, '+')));
        })),
      h('div', { class: 'stack' },
        h('button', { class: 'primary', type: 'button', onclick: () => { offlineSave(); render(); } }, 'Save scores'),
        h('button', { class: 'ghost', type: 'button', disabled: S.busy, onclick: act(async () => { O.round -= 1; await offlineNext(); }) }, 'Skip this saying'))];
  }

  if (O.stage === 'board') {
    const q = O.cur.q;
    return [bar, promptCard(q.origin, q.first, q.second, q.note), board('Scores', true),
      h('div', { class: 'stack' },
        h('button', { class: 'primary', type: 'button', disabled: S.busy, onclick: act(offlineNext) }, 'Next saying'),
        confirmButton('oend', 'End game', 'End the game now?', () => { O.stage = 'ended'; saveO(); render(); }))];
  }

  const best = Math.max(0, ...O.players.map(p => p.score));
  const winners = O.players.filter(p => p.score === best).map(p => p.name);
  return [
    h('section', { class: 'hero' }, h('h1', {}, winners.join(' & ') + (winners.length > 1 ? ' win!' : ' wins!')),
      h('p', {}, `After ${O.round} ${O.round === 1 ? 'saying' : 'sayings'}.`)),
    board('Final scores', false),
    h('div', { class: 'stack' },
      h('button', { class: 'primary', type: 'button', onclick: () => {
        O = { stage: 'setup', players: O.players.map(p => ({ ...p, score: 0, last: 0 })), used: O.used, round: 0, cur: null };
        saveO(); render();
      } }, 'Play again with the same players'),
      h('button', { class: 'ghost', type: 'button', onclick: () => { O = null; store.del('hap.offline'); go('home'); } }, 'Finish')),
  ];
}

// ---------------------------------------------------------------- render

const app = document.getElementById('app');

function render() {
  const active = document.activeElement;
  const key = active && active.getAttribute && active.getAttribute('data-k');
  const sel = key && 'selectionStart' in active ? [active.selectionStart, active.selectionEnd] : null;

  let kids;
  if (S.view === 'room') kids = viewRoom();
  else if (S.view === 'host') kids = viewHost();
  else if (S.view === 'join') kids = viewJoin();
  else if (S.view === 'offline') kids = viewOffline();
  else kids = viewHome();

  const note = S.note ? h('p', { class: 'warn', role: 'alert' }, S.note) : null;
  app.replaceChildren(...[note, ...kids].flat(Infinity).filter(Boolean));

  if (key) {
    const el = app.querySelector(`[data-k="${key}"]`);
    if (el) {
      el.focus({ preventScroll: true });
      if (sel) { try { el.setSelectionRange(sel[0], sel[1]); } catch { /* not a text field */ } }
    }
  }
}

// ---------------------------------------------------------------- start

const codeFromHash = () => (location.hash || '').replace(/[^A-Za-z]/g, '').toUpperCase();

// Opening an invite link while the page is already open.
window.addEventListener('hashchange', () => {
  const code = codeFromHash();
  if (code.length === 4 && S.view !== 'room' && S.view !== 'offline') { S.draft.code = code; go('join'); }
});

async function start() {
  S.draft.name = store.get('hap.name') || '';
  const hashCode = codeFromHash();
  if (hashCode.length === 4) { S.draft.code = hashCode; S.view = 'join'; }
  render();
  try {
    S.sync = await createSync();
  } catch (err) {
    console.error(err); S.sync = null; S.syncError = err;
  }
  if (S.sync && S.sync.mock) window.__state = S; // test hook, mock mode only
  if (S.sync) {
    const saved = store.get(roomKey());
    const code = saved || (hashCode.length === 4 ? hashCode : null);
    if (code) {
      try {
        const [meta, mine] = await Promise.all([
          S.sync.get(`rooms/${code}/meta`),
          S.sync.get(`rooms/${code}/players/${S.sync.uid}`),
        ]);
        if (meta && mine) await enterRoom(code);
        else if (saved) store.del(roomKey());
      } catch (err) { console.error(err); }
    }
  }
  render();
}

start();
