// Pure game rules: no DOM, no network. Shared by the game and the tests.

export const POINTS = { right: 2, fooled: 1 };
export const MIN_PLAYERS = 3;
export const MAX_PLAYERS = 12;
export const MAX_ANSWER = 160;

// Loose comparison key: case, accents and punctuation are ignored.
export function norm(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

// Give every ending the same shape, so typing style does not give the real one away.
export function tidy(s) {
  let t = String(s || '').replace(/\s+/g, ' ').trim();
  t = t.replace(/^["“”'‘’…. ]+/, '').replace(/["“”'‘’ ]+$/, '');
  t = t.replace(/[.,;:\s]+$/, '');
  if (!t) return '';
  if (!/[?!]$/.test(t)) t += '.';
  if (!/^(I|I'\w+|God)\b/.test(t)) t = t[0].toLowerCase() + t.slice(1);
  return t.slice(0, MAX_ANSWER + 1);
}

export function shuffle(arr, rng = Math.random) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// real: the true ending. answers: { uid: text }.
// Returns { options: [{id, text, real, authors}], matched: [uid] } in shuffled order.
// Answers equal to the real ending are merged into it (their authors are "matched").
// Identical fakes are merged into one option with several authors.
export function buildOptions(real, answers, rng = Math.random) {
  const realKey = norm(real);
  const matched = [];
  const groups = new Map();
  for (const uid of Object.keys(answers || {}).sort()) {
    const text = tidy(answers[uid]);
    const key = norm(text);
    if (!key) continue;
    if (key === realKey) { matched.push(uid); continue; }
    if (!groups.has(key)) groups.set(key, { text, real: false, authors: [] });
    groups.get(key).authors.push(uid);
  }
  const list = shuffle([{ text: tidy(real), real: true, authors: [] }, ...groups.values()], rng);
  list.forEach((o, i) => { o.id = 'o' + (i + 1); });
  return { options: list, matched };
}

// votes: { uid: optionId }. Returns { gains: {uid: n}, voters: {optionId: [uid]} }.
// A vote for your own ending, or from a matched player, counts for nothing.
export function scoreRound(options, matched, votes) {
  const gains = {};
  const voters = {};
  const add = (uid, n) => { gains[uid] = (gains[uid] || 0) + n; };
  for (const uid of matched || []) add(uid, POINTS.right);
  for (const o of options) voters[o.id] = [];
  for (const uid of Object.keys(votes || {}).sort()) {
    if ((matched || []).includes(uid)) continue;
    const o = options.find(x => x.id === votes[uid]);
    if (!o) continue;
    const authors = o.authors || [];
    if (authors.includes(uid)) continue;
    voters[o.id].push(uid);
    if (o.real) add(uid, POINTS.right);
    else for (const a of authors) add(a, POINTS.fooled);
  }
  return { gains, voters };
}

export function pickQuote(quotes, used, rng = Math.random) {
  let pool = quotes.filter(q => !(used || []).includes(q.id));
  let reset = false;
  if (!pool.length) { pool = quotes.slice(); reset = true; }
  return { quote: pool[Math.floor(rng() * pool.length)], reset };
}

const CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
export function makeCode(rng = Math.random) {
  let c = '';
  for (let i = 0; i < 4; i++) c += CODE_LETTERS[Math.floor(rng() * CODE_LETTERS.length)];
  return c;
}
