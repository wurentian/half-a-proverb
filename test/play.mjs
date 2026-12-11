// End-to-end play-through against the in-browser mock database.
// Usage: node test/play.mjs   (starts its own static server)
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { extname, join as pjoin, normalize } from 'node:path';
import assert from 'node:assert/strict';

const { chromium } = createRequire(import.meta.url)('playwright');
const ROOT = new URL('..', import.meta.url).pathname;
const SHOTS = process.env.SHOTS || pjoin(ROOT, 'test', 'shots');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };

const server = createServer(async (req, res) => {
  try {
    let p = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (p.endsWith('/')) p += 'index.html';
    const body = await readFile(pjoin(ROOT, p));
    res.writeHead(200, { 'content-type': TYPES[extname(p)] || 'application/octet-stream' });
    res.end(body);
  } catch { res.writeHead(404); res.end('not found'); }
});
await new Promise(r => server.listen(0, r));
const BASE = `http://localhost:${server.address().port}/`;
await mkdir(SHOTS, { recursive: true });

const browser = await chromium.launch();
const results = [];
async function scenario(name, fn) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const errors = [];
  ctx.on('weberror', e => errors.push(String(e.error())));
  try {
    await fn(ctx, errors);
    assert.deepEqual(errors, [], 'page errors');
    results.push([name, 'pass']);
  } catch (err) {
    results.push([name, 'FAIL: ' + err.message]);
    console.error(err);
  }
  await ctx.close();
}

const btn = (page, name) => page.getByRole('button', { name, exact: true });
const state = page => page.evaluate(() => JSON.parse(JSON.stringify({
  pub: window.__state.pub, hp: window.__state.hp, uid: window.__state.sync.uid, view: window.__state.view,
})));
const reads = page => page.evaluate(() => window.__mockReads);

async function open(ctx, errors) {
  const page = await ctx.newPage();
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(BASE + '?mock=1');
  await page.getByRole('button', { name: 'Host a game' }).waitFor();
  return page;
}

async function host(ctx, errors, mode, name) {
  const page = await open(ctx, errors);
  await btn(page, 'Host a game').click();
  await page.getByRole('radio', { name: new RegExp('^' + mode) }).click();
  await page.getByLabel('Your name').fill(name);
  await btn(page, 'Create room').click();
  await page.locator('.bigcode').waitFor();
  return { page, code: (await page.locator('.bigcode').textContent()).trim() };
}

async function join(ctx, errors, code, name) {
  const page = await open(ctx, errors);
  await btn(page, 'Join a game').click();
  await page.getByLabel('Room code').fill(code.toLowerCase());
  await page.getByLabel('Your name').fill(name);
  await btn(page, 'Join').click();
  await page.getByText('Waiting for the host to start.').waitFor();
  return page;
}

async function answer(page, text, last = false) {
  await page.getByLabel('Your ending').fill(text);
  await btn(page, 'Submit').click();
  if (!last) await page.getByText('Your ending is in.').waitFor(); // the last answer moves everyone on
}

async function scores(page) {
  return page.evaluate(() => Object.fromEntries(Object.entries(window.__state.pub.scores || {})
    .map(([u, n]) => [window.__state.pub.roster[u], n])));
}

// A player page must never have been handed host-only data.
async function assertNoLeak(page, secret, label) {
  const r = await reads(page);
  assert.ok(!r.some(p => /hostPrivate/.test(p) || /\/subs$/.test(p)), `${label}: read a host-only path`);
  const s = await state(page);
  assert.equal(s.hp, null, `${label}: has host private data`);
  if (secret) assert.ok(!JSON.stringify(s.pub).includes(secret), `${label}: received the real ending early`);
}

// ------------------------------------------------------------------ Online

await scenario('online: lobby limits, full round, scoring, merge rules, rejoin, skip, end', async (ctx, errors) => {
  const { page: H, code } = await host(ctx, errors, 'Online', 'Hana');
  assert.match(code, /^[A-Z]{4}$/);
  const P1 = await join(ctx, errors, code, 'Ana');
  await H.getByText('Players (2)').waitFor();
  assert.ok(await btn(H, 'Start the game').isDisabled(), 'start must be disabled with 2 players');

  // duplicate names are refused
  const dup = await open(ctx, errors);
  await btn(dup, 'Join a game').click();
  await dup.getByLabel('Room code').fill(code);
  await dup.getByLabel('Your name').fill('ana');
  await btn(dup, 'Join').click();
  await dup.getByText('already has this name').waitFor();
  await dup.close();

  const P2 = await join(ctx, errors, code, 'Ben');
  const P3 = await join(ctx, errors, code, 'Cy');
  const P4 = await join(ctx, errors, code, 'Di');
  const X = await join(ctx, errors, code, 'Kicked');
  await H.getByText('Players (6)').waitFor();
  await btn(H, 'Remove Kicked').click();
  await X.getByText('You were removed from the game.').waitFor();
  await X.close();
  await H.getByText('Players (5)').waitFor();
  await H.screenshot({ path: pjoin(SHOTS, 'online-lobby-host.png') });

  await btn(H, 'Start the game').click();
  await P4.getByLabel('Your ending').waitFor();
  const real = (await state(H)).hp.second;
  for (const [p, n] of [[P1, 'Ana'], [P2, 'Ben'], [P3, 'Cy'], [P4, 'Di']]) await assertNoLeak(p, real, n + ' (write)');
  await P2.screenshot({ path: pjoin(SHOTS, 'online-write-player.png') });

  await answer(P1, real.toUpperCase());        // matches the real ending
  await answer(P2, 'the moon laughs');
  await answer(P3, 'The Moon laughs.');        // same fake as Ben
  await answer(P4, 'nobody minds');
  await answer(H, 'the host invents', true);

  await P2.getByText('Which ending is real?').waitFor();
  await P1.getByText('You wrote the real ending').waitFor();
  let s = await state(P2);
  assert.equal(s.pub.options.length, 4, 'real + merged fake + 2 fakes');
  assert.ok(!JSON.stringify(s.pub.options).includes('real'), 'options must not be labelled');
  assert.ok(!JSON.stringify(s.pub.options).includes('authors'), 'options must not carry authors');
  await assertNoLeak(P2, null, 'Ben (vote)');
  assert.ok(await P2.getByRole('radio', { name: /the moon laughs/i }).isDisabled(), 'cannot vote for own ending');
  await P2.screenshot({ path: pjoin(SHOTS, 'online-vote-player.png') });

  // rejoin: Di reloads mid-vote and keeps the seat
  await P4.reload();
  await P4.getByText('Which ending is real?').waitFor();

  const realText = (await state(H)).hp.options.find(o => o.real).text;
  const pick = (page, re) => page.getByRole('radio', { name: re }).click();
  const esc = t => new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  await pick(H, esc(realText));               // Hana +2
  await pick(P2, /the host invents/);         // Hana +1
  await pick(P3, esc(realText));              // Cy +2
  await pick(P4, /the moon laughs/i);          // Ben +1, Cy +1

  await P2.getByText('Who wrote what').waitFor();
  assert.deepEqual(await scores(H), { Hana: 3, Ana: 2, Ben: 1, Cy: 3, Di: 0 });
  assert.deepEqual(await scores(P4), { Hana: 3, Ana: 2, Ben: 1, Cy: 3, Di: 0 });
  await P2.getByText('Written by Ben, Cy').waitFor();
  await P2.getByText('also written by Ana').waitFor();
  await P2.screenshot({ path: pjoin(SHOTS, 'online-reveal-player.png'), fullPage: true });

  // round 2: skip, then continue without waiting
  await btn(H, 'Next saying').click();
  await P1.getByLabel('Your ending').waitFor();
  const before = (await state(H)).pub;
  await btn(H, 'Skip this saying').click();
  await H.waitForFunction(rid => window.__state.pub.rid !== rid, before.rid);
  s = await state(H);
  assert.equal(s.pub.round, 2, 'skip keeps the round number');
  await P1.waitForFunction(rid => window.__state.pub.rid === rid, s.pub.rid); // Ana has the new saying
  await answer(P1, 'only ana answers');
  await H.getByText('Answers in: 1 of 5').waitFor();
  await btn(H, 'Continue without waiting').click();
  await P2.getByText('Which ending is real?').waitFor();
  await pick(P2, /only ana answers/);         // Ana +1
  await btn(H, 'Reveal without waiting').click();
  await P2.getByText('Who wrote what').waitFor();
  assert.deepEqual(await scores(H), { Hana: 3, Ana: 3, Ben: 1, Cy: 3, Di: 0 });

  // host reloads and can still run the game
  await H.reload();
  await btn(H, 'End game').click();
  await btn(H, 'End the game now?').click();
  await P1.getByText('Final scores').waitFor();
  await P1.getByText('Ana & Cy & Hana win!').waitFor();
  await P1.screenshot({ path: pjoin(SHOTS, 'online-final-player.png') });
});

// ------------------------------------------------------------------ Hybrid

await scenario('hybrid: host reads unmarked list, records votes, plays too', async (ctx, errors) => {
  const { page: H, code } = await host(ctx, errors, 'Hybrid', 'Hana');
  const P1 = await join(ctx, errors, code, 'Ana');
  const P2 = await join(ctx, errors, code, 'Ben');
  const P3 = await join(ctx, errors, code, 'Cy');
  await H.getByText('Players (4)').waitFor();
  await btn(H, 'Start the game').click();
  await P1.getByLabel('Your ending').waitFor();
  const real = (await state(H)).hp.second;

  await answer(H, 'hana made this up');
  await answer(P1, 'ana made this up');
  await answer(P2, 'ben made this up');
  await answer(P3, 'cy made this up', true);

  await H.getByText('Read these aloud').waitFor();
  await P1.getByText('Listen up').waitFor();
  for (const [p, n] of [[P1, 'Ana'], [P2, 'Ben'], [P3, 'Cy']]) {
    await assertNoLeak(p, real, n + ' (hybrid vote)');
    assert.equal((await state(p)).pub.options, undefined, 'players get no option list in hybrid');
  }
  assert.equal(await H.locator('.readlist li').count(), 5);
  const listHtml = await H.locator('.readlist').innerHTML();
  assert.ok(!/real|class=/.test(listHtml), 'host list must not mark the real ending');
  await H.screenshot({ path: pjoin(SHOTS, 'hybrid-vote-host.png'), fullPage: true });

  const opts = (await state(H)).hp.options;
  const idx = pred => String(opts.findIndex(pred) + 1);
  const realN = idx(o => o.real), anaN = idx(o => /^ana made/.test(o.text));
  const choose = (who, n) => H.getByLabel(who).selectOption({ label: 'Ending ' + n });
  await choose(/^Hana/, realN);   // Hana +2
  await choose(/^Ana/, realN);    // Ana +2
  await choose(/^Ben/, anaN);     // Ana +1
  await choose(/^Cy/, anaN);      // Ana +1
  await btn(H, 'Reveal the real ending').click();
  await P1.getByText('Who wrote what').waitFor();
  assert.deepEqual(await scores(P1), { Hana: 2, Ana: 4, Ben: 0, Cy: 0 });
  await btn(H, 'Next saying').click();
  await P1.getByLabel('Your ending').waitFor();
  assert.equal((await state(P1)).pub.round, 2);
});

// ------------------------------------------------------------------ Full room

await scenario('a 13th player is refused', async (ctx, errors) => {
  const { page: H, code } = await host(ctx, errors, 'Online', 'P1');
  for (let i = 2; i <= 12; i++) await (await join(ctx, errors, code, 'P' + i)).close();
  await H.getByText('Players (12)').waitFor();
  const extra = await open(ctx, errors);
  await btn(extra, 'Join a game').click();
  await extra.getByLabel('Room code').fill(code);
  await extra.getByLabel('Your name').fill('P13');
  await btn(extra, 'Join').click();
  await extra.getByText('That game is full (12 players).').waitFor();
  assert.ok(await btn(H, 'Start the game').isEnabled());
});

// ------------------------------------------------------------------ Offline (no server configured)

await scenario('offline: one device keeps score, works without Firebase', async (ctx, errors) => {
  const page = await ctx.newPage();
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(BASE);
  await btn(page, 'Host a game').click();
  await page.getByText('one-time Firebase setup').waitFor({ state: 'hidden' }).catch(() => {});
  await page.getByRole('radio', { name: /^Offline/ }).click();
  await btn(page, 'Set up players').click();
  for (const n of ['Ana', 'Ben']) { await page.getByLabel('Player name').fill(n); await btn(page, 'Add').click(); }
  assert.ok(await btn(page, 'Start the game').isDisabled(), 'needs 3 players');
  await page.getByLabel('Player name').fill('Cy'); await btn(page, 'Add').click();
  await btn(page, 'Start the game').click();
  await page.locator('.quote').waitFor();
  assert.equal(await page.locator('.secret').count(), 0, 'real ending hidden until asked');
  await btn(page, 'Show me the real ending (host only)').click();
  await page.locator('.secret').waitFor();
  await page.screenshot({ path: pjoin(SHOTS, 'offline-round.png'), fullPage: true });
  await page.locator('.markrow', { hasText: 'Ana' }).getByLabel('guessed right').check();
  await btn(page, 'One more vote for Ben').click();
  await btn(page, 'One more vote for Ben').click();
  await btn(page, 'Save scores').click();
  const rows = await page.locator('.scores li').allTextContents();
  assert.deepEqual(rows, ['Ana+22', 'Ben+22', 'Cy0']);
  await page.reload();                       // scoreboard survives a reload
  await btn(page, 'Host a game').click();
  await page.getByRole('radio', { name: /^Offline/ }).click();
  await btn(page, 'Set up players').click();
  await btn(page, 'Next saying').waitFor();
  await btn(page, 'End game').click();
  await btn(page, 'End the game now?').click();
  await page.getByText('Ana & Ben win!').waitFor();
});

// ------------------------------------------------------------------ desktop screenshot

await scenario('desktop layout renders', async (ctx, errors) => {
  const page = await ctx.newPage();
  await page.setViewportSize({ width: 1280, height: 800 });
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(BASE + '?mock=1');
  await btn(page, 'Host a game').waitFor();
  await page.screenshot({ path: pjoin(SHOTS, 'home-desktop.png') });
  await btn(page, 'Host a game').click();
  await page.screenshot({ path: pjoin(SHOTS, 'host-desktop.png') });
});

await browser.close();
server.close();
console.log('\n' + results.map(([n, r]) => `${r === 'pass' ? 'PASS' : 'FAIL'}  ${n}${r === 'pass' ? '' : '\n      ' + r}`).join('\n'));
process.exit(results.every(([, r]) => r === 'pass') ? 0 : 1);
