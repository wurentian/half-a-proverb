// Security-rule tests. Run with the Firebase emulator:
//   npx firebase emulators:exec --only database --project demo-hap "node --test test/rules.test.mjs"
import { test, before, after } from 'node:test';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { ref, get, set, update, remove } from 'firebase/database';

let env;
const db = uid => (uid ? env.authenticatedContext(uid) : env.unauthenticatedContext()).database();
const R = 'rooms/ABCD/';

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-hap',
    database: { rules: readFileSync(new URL('../database.rules.json', import.meta.url), 'utf8') },
  });
  await env.clearDatabase();
  // host creates the room the way the game does
  const h = db('host');
  await assertSucceeds(set(ref(h, R + 'meta'), { hostUid: 'host', mode: 'online', createdAt: 1 }));
  await assertSucceeds(set(ref(h, R + 'public'), { phase: 'lobby', mode: 'online', round: 0 }));
  await assertSucceeds(set(ref(h, R + 'players/host'), { name: 'Hana', joinedAt: 1 }));
  await assertSucceeds(set(ref(db('ana'), R + 'players/ana'), { name: 'Ana', joinedAt: 2 }));
  await assertSucceeds(set(ref(db('ben'), R + 'players/ben'), { name: 'Ben', joinedAt: 3 }));
});
after(() => env.cleanup());

test('signed-out visitors can do nothing', async () => {
  await assertFails(get(ref(db(null), R + 'meta')));
  await assertFails(get(ref(db(null), R + 'public')));
  await assertFails(set(ref(db(null), R + 'players/x'), { name: 'X' }));
});

test('nobody can read the whole database or a whole room', async () => {
  await assertFails(get(ref(db('host'), 'rooms')));
  await assertFails(get(ref(db('ana'), 'rooms/ABCD')));
});

test('a room cannot be taken over or created in someone else\'s name', async () => {
  await assertFails(set(ref(db('ana'), R + 'meta'), { hostUid: 'ana', mode: 'online' }));
  await assertFails(set(ref(db('ana'), 'rooms/WXYZ/meta'), { hostUid: 'host', mode: 'online' }));
  await assertFails(set(ref(db('ana'), 'rooms/bad-code/meta'), { hostUid: 'ana', mode: 'online' }));
  await assertSucceeds(set(ref(db('ana'), 'rooms/WXYZ/meta'), { hostUid: 'ana', mode: 'online' }));
});

test('only the host writes the public game state; everyone signed in reads it', async () => {
  await assertSucceeds(get(ref(db('ana'), R + 'public')));
  await assertFails(update(ref(db('ana'), R + 'public'), { phase: 'ended' }));
  await assertFails(set(ref(db('ana'), R + 'public/scores/ana'), 99));
  await assertSucceeds(set(ref(db('host'), R + 'public/submitted'), { ana: true }));
  await assertSucceeds(update(ref(db('host'), R + 'public'), { phase: 'vote', 'roster/ben': null }));
});

test('players manage only their own seat; the host can remove anyone', async () => {
  await assertSucceeds(get(ref(db('ana'), R + 'players')));
  await assertFails(set(ref(db('ana'), R + 'players/ben'), { name: 'Hacked', joinedAt: 1 }));
  await assertFails(remove(ref(db('ana'), R + 'players/ben')));
  await assertFails(set(ref(db('ana'), R + 'players/ana'), { name: 'x'.repeat(21), joinedAt: 1 }));
  await assertFails(set(ref(db('ana'), R + 'players/ana'), { joinedAt: 1 }));
  await assertSucceeds(remove(ref(db('host'), R + 'players/ben')));
  await assertSucceeds(remove(ref(db('ana'), R + 'players/ana')));
  await assertSucceeds(set(ref(db('ana'), R + 'players/ana'), { name: 'Ana', joinedAt: 2 }));
});

test('answers and votes are private to their author and the host', async () => {
  await assertSucceeds(set(ref(db('ana'), R + 'subs/ana'), { rid: 'r1', answer: 'the moon laughs' }));
  await assertSucceeds(update(ref(db('ana'), R + 'subs/ana'), { rid: 'r1', vote: 'o2' }));
  await assertSucceeds(get(ref(db('ana'), R + 'subs/ana')));
  await assertFails(get(ref(db('ben'), R + 'subs/ana')));
  await assertFails(get(ref(db('ben'), R + 'subs')));
  await assertFails(set(ref(db('ben'), R + 'subs/ana'), { rid: 'r1', answer: 'forged' }));
  await assertFails(set(ref(db('ana'), R + 'subs/ana'), { rid: 'r1', answer: 'x'.repeat(201) }));
  await assertSucceeds(get(ref(db('host'), R + 'subs')));
});

test('the real ending and the mixed list stay with the host', async () => {
  await assertSucceeds(set(ref(db('host'), R + 'hostPrivate'), { quoteId: 1, second: 'secret', used: [1] }));
  await assertSucceeds(update(ref(db('host'), R + 'hostPrivate/hvotes'), { ana: 'o1' }));
  await assertSucceeds(get(ref(db('host'), R + 'hostPrivate')));
  await assertFails(get(ref(db('ana'), R + 'hostPrivate')));
  await assertFails(get(ref(db('ana'), R + 'hostPrivate/second')));
  await assertFails(set(ref(db('ana'), R + 'hostPrivate/second'), 'x'));
});
