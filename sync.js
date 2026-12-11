// Realtime sync adapter. The game only ever talks to this interface:
//   uid                      this device's stable id
//   get(path)                -> value or null
//   set(path, value)         replace
//   update(path, patch)      shallow merge (keys may be "a/b" sub-paths)
//   remove(path)
//   on(path, cb, onError)    -> unsubscribe function; cb(value or null)
//
// Returns null when Firebase has not been configured yet.

import config from './firebase-config.js';

const SDK = 'https://www.gstatic.com/firebasejs/10.12.2/';

export async function createSync() {
  if (new URLSearchParams(location.search).has('mock')) {
    const { createMockSync } = await import('./test/mock-sync.js');
    return createMockSync();
  }
  if (!config || !config.databaseURL) return null;

  const [{ initializeApp }, auth, db] = await Promise.all([
    import(SDK + 'firebase-app.js'),
    import(SDK + 'firebase-auth.js'),
    import(SDK + 'firebase-database.js'),
  ]);
  const app = initializeApp(config);
  const cred = await auth.signInAnonymously(auth.getAuth(app));
  const database = db.getDatabase(app);
  const ref = p => db.ref(database, p);

  return {
    uid: cred.user.uid,
    async get(path) { return (await db.get(ref(path))).val(); },
    set(path, value) { return db.set(ref(path), value); },
    update(path, patch) { return db.update(ref(path), patch); },
    remove(path) { return db.remove(ref(path)); },
    on(path, cb, onError) {
      return db.onValue(ref(path), snap => cb(snap.val()), err => {
        console.warn('sync error on', path, err);
        if (onError) onError(err);
      });
    },
  };
}
