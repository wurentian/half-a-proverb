// In-browser stand-in for Firebase, used with ?mock=1 for tests and local demos.
// Data lives in localStorage (one key per leaf value) so several tabs of the
// same browser share one "database". Each tab gets its own uid.
// It enforces the same read restrictions as database.rules.json for the
// host-only paths, so tests can prove players never receive hidden data.

const PRE = 'mockdb:';

function flatten(path, value, out) {
  if (value === null || value === undefined) return;
  if (typeof value === 'object' && !Array.isArray(value)) {
    for (const k of Object.keys(value)) flatten(path + '/' + k, value[k], out);
  } else if (Array.isArray(value) && value.length === 0) {
    return; // like Firebase: empty lists are not stored
  } else {
    out[path] = JSON.stringify(value);
  }
}

function keysUnder(path) {
  const res = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (!k.startsWith(PRE)) continue;
    const p = k.slice(PRE.length);
    if (p === path || p.startsWith(path + '/')) res.push(p);
  }
  return res;
}

function read(path) {
  const exact = localStorage.getItem(PRE + path);
  if (exact !== null) return JSON.parse(exact);
  const keys = keysUnder(path);
  if (!keys.length) return null;
  const root = {};
  for (const p of keys) {
    const parts = p.slice(path.length + 1).split('/');
    let node = root;
    for (let i = 0; i < parts.length - 1; i++) node = node[parts[i]] ??= {};
    node[parts[parts.length - 1]] = JSON.parse(localStorage.getItem(PRE + p));
  }
  return root;
}

export function createMockSync() {
  let uid = sessionStorage.getItem('mock-uid');
  if (!uid) {
    uid = 'u' + Math.random().toString(36).slice(2, 10);
    sessionStorage.setItem('mock-uid', uid);
  }
  const listeners = new Set();
  window.__mockReads = []; // every path this tab has been given data for

  function allowed(path) {
    const m = path.match(/^rooms\/([^/]+)\/(.*)$/);
    if (!m) return false; // nothing outside a room is readable
    const [, code, rest] = m;
    const host = read(`rooms/${code}/meta/hostUid`);
    if (rest === 'hostPrivate' || rest.startsWith('hostPrivate/')) return host === uid;
    if (rest === 'subs') return host === uid;
    if (rest.startsWith('subs/')) return host === uid || rest.split('/')[1] === uid;
    return true;
  }

  function related(a, b) {
    return a === b || a.startsWith(b + '/') || b.startsWith(a + '/');
  }

  function notify(changed) {
    for (const l of [...listeners]) {
      if (!changed.some(p => related(p, l.path))) continue;
      const v = read(l.path);
      const sig = JSON.stringify(v);
      if (sig === l.sig) continue;
      l.sig = sig;
      window.__mockReads.push(l.path);
      l.cb(v);
    }
  }

  function write(path, value) {
    const changed = [path];
    for (const p of keysUnder(path)) localStorage.removeItem(PRE + p);
    // a value written below an existing leaf replaces that leaf
    const parts = path.split('/');
    for (let i = 1; i < parts.length; i++) localStorage.removeItem(PRE + parts.slice(0, i).join('/'));
    const out = {};
    flatten(path, value, out);
    for (const k of Object.keys(out)) localStorage.setItem(PRE + k, out[k]);
    return changed;
  }

  // Another tab's write arrives as one event per leaf. Wait for the burst to
  // finish so listeners see the whole write at once, as they would with Firebase.
  let pending = [], timer = null;
  window.addEventListener('storage', e => {
    if (!e.key || !e.key.startsWith(PRE)) return;
    pending.push(e.key.slice(PRE.length));
    clearTimeout(timer);
    timer = setTimeout(() => { const c = pending; pending = []; notify(c); }, 25);
  });

  return {
    uid,
    mock: true,
    async get(path) {
      if (!allowed(path)) throw new Error('permission denied: ' + path);
      window.__mockReads.push(path);
      return read(path);
    },
    async set(path, value) { notify(write(path, value)); },
    async update(path, patch) {
      const changed = [];
      for (const k of Object.keys(patch)) changed.push(...write(path + '/' + k, patch[k]));
      notify(changed);
    },
    async remove(path) { notify(write(path, null)); },
    on(path, cb, onError) {
      if (!allowed(path)) {
        const err = new Error('permission denied: ' + path);
        if (onError) onError(err);
        return () => {};
      }
      const l = { path, cb, sig: undefined };
      listeners.add(l);
      queueMicrotask(() => {
        if (!listeners.has(l) || l.sig !== undefined) return;
        const v = read(path);
        l.sig = JSON.stringify(v);
        window.__mockReads.push(path);
        cb(v);
      });
      return () => listeners.delete(l);
    },
  };
}
