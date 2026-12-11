// Plays one Online round through the real Firebase SDK against the local emulators.
//   npx firebase emulators:exec --only database,auth --project demo-hap "node test/firebase-e2e.mjs"
// The SDK files and sign-in calls are redirected to local copies/emulators, so
// this needs no internet and no real Firebase project.
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join as pjoin, normalize } from 'node:path';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const ROOT = new URL('..', import.meta.url).pathname;
const SDK_DIR = pjoin(ROOT, 'node_modules', 'firebase');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
const CONFIG = `export default { apiKey: "fake-key", authDomain: "demo-hap.firebaseapp.com",
  databaseURL: "http://127.0.0.1:9000/?ns=demo-hap-default-rtdb", projectId: "demo-hap", appId: "1:1:web:1" };`;

const server = createServer(async (req, res) => {
  try {
    let p = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (p.endsWith('/')) p += 'index.html';
    const body = p === '/firebase-config.js' ? CONFIG : await readFile(pjoin(ROOT, p));
    res.writeHead(200, { 'content-type': TYPES[extname(p)] || 'application/octet-stream' });
    res.end(body);
  } catch { res.writeHead(404); res.end('not found'); }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}/`;

const browser = await chromium.launch();
const errors = [];
async function device() {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.route('https://www.gstatic.com/firebasejs/**', async route => {
    const file = new URL(route.request().url()).pathname.split('/').pop();
    route.fulfill({ contentType: 'text/javascript', body: await readFile(pjoin(SDK_DIR, file)) });
  });
  for (const host of ['identitytoolkit.googleapis.com', 'securetoken.googleapis.com']) {
    await ctx.route(`https://${host}/**`, async route => {
      const u = new URL(route.request().url());
      const r = await fetch(`http://127.0.0.1:9099/${host}${u.pathname}${u.search}`, {
        method: route.request().method(), headers: { 'content-type': 'application/json' },
        body: route.request().postData() || undefined,
      });
      route.fulfill({ status: r.status, contentType: 'application/json', body: await r.text(),
        headers: { 'access-control-allow-origin': '*' } });
    });
  }
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push(String(e)));
  if (process.env.HAP_DEBUG) { page.on('console', m => console.log('console', m.type(), m.text().slice(0,300))); page.on('requestfailed', r => console.log('failed', r.url().slice(0,120), r.failure()?.errorText)); page.on('request', r => { if (!r.url().startsWith(BASE)) console.log('req', r.method(), r.url().slice(0,120)); }); }
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(BASE);
  return page;
}
const btn = (page, name) => page.getByRole('button', { name, exact: true });

try {
  const H = await device();
  await btn(H, 'Host a game').click();
  await H.getByLabel('Your name').fill('Hana');
  await btn(H, 'Create room').click();
  await H.locator('.bigcode').waitFor();
  const code = (await H.locator('.bigcode').textContent()).trim();

  const players = [];
  for (const name of ['Ana', 'Ben']) {
    const p = await device();
    await p.goto(BASE + '#' + code);              // invite link pre-fills the code
    await p.getByLabel('Your name').fill(name);
    await btn(p, 'Join').click();
    await p.getByText('Waiting for the host to start.').waitFor();
    players.push(p);
  }
  const [A, B] = players;
  await H.getByText('Players (3)').waitFor();
  await btn(H, 'Start the game').click();

  const answer = async (page, text) => { await page.getByLabel('Your ending').fill(text); await btn(page, 'Submit').click(); };
  await A.getByLabel('Your ending').waitFor();
  await answer(A, 'ana invented this');
  await answer(B, 'ben invented this');
  await H.getByText('Answers in: 2 of 3').waitFor();
  await answer(H, 'hana invented this');

  await A.getByText('Which ending is real?').waitFor();
  assert.equal(await A.locator('.option').count(), 4);
  await B.reload();                                // rejoin with the same Firebase identity
  await B.getByText('Which ending is real?').waitFor();
  await A.getByRole('radio', { name: /ben invented this/ }).click();   // Ben +1
  await B.getByRole('radio', { name: /\bana invented this/ }).click();   // Ana +1
  await H.getByRole('radio', { name: /\bana invented this/ }).click();   // Ana +1
  await A.getByText('Who wrote what').waitFor();
  const rows = await A.locator('.scores li').allTextContents();
  assert.deepEqual(rows, ['Ana+22', 'Ben+11', 'Hana0']);

  await H.reload();                                // host resumes after a reload
  await btn(H, 'Next saying').click();
  await A.getByLabel('Your ending').waitFor();
  assert.deepEqual(errors.filter(e => !/favicon/.test(e)), []);
  console.log('PASS  real Firebase SDK + rules: create, join by link, play a round, rejoin, host resume');
} catch (err) {
  console.error(err); console.error('page errors:', errors);
  console.log('FAIL  real Firebase SDK round');
  process.exitCode = 1;
}
await browser.close();
server.close();
