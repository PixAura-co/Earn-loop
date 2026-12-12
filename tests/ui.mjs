// UI journey test in preview (local storage) mode. Run: node tests/ui.mjs [screenshotDir]
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let chromium; try { ({ chromium } = require('playwright')); } catch { ({ chromium } = require(path.join(process.env.NODE_PATH || '', 'playwright'))); }
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const shots = process.argv[2]; if (shots) fs.mkdirSync(shots, { recursive: true });
const types = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
const srv = http.createServer((q, r) => { const f = path.join(root, q.url.split('?')[0] === '/' ? 'index.html' : q.url.split('?')[0]); fs.readFile(f, (e, d) => { if (e) { r.writeHead(404); r.end(); } else { r.writeHead(200, { 'content-type': types[path.extname(f)] || 'text/plain' }); r.end(d); } }); }).listen(0);
const base = `http://localhost:${srv.address().port}/`;
const SAMPLE = `MEGA GIVEAWAY: Win $500\nJoin @alpha_news and https://t.me/beta_group\nStart @reward_bot\nInvite 3 friends to unlock your entry\nLike and share this post\nOnly 18+ residents are eligible\nEnds 25 December 2027 at 8pm`;
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, colorScheme: 'light', acceptDownloads: true, permissions: [] });
const p = await ctx.newPage();
const errors = []; p.on('pageerror', e => errors.push(e.message)); p.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
const shot = n => shots && p.screenshot({ path: path.join(shots, n + '.png') });
let ok = 0; const step = async (n, f) => { try { await f(); ok++; console.log('ok   ' + n); } catch (e) { console.error('FAIL ' + n + '\n' + e.message); process.exitCode = 1; await shot('FAIL-' + n.replace(/\W+/g, '-')); } };
await p.goto(base); await p.waitForSelector('.tiles');
const wait = ms => p.waitForTimeout(ms);

await step('home empty state and preview notice', async () => { assert.match(await p.textContent('#main'), /Get started/); assert.match(await p.textContent('#main'), /Preview mode/); await wait(900); await shot('01-home-empty'); });
await step('add giveaway by pasting, review, save', async () => {
  await p.click('text=Add giveaway >> nth=0'); await p.waitForSelector('#g-text'); await p.fill('#g-text', SAMPLE); await p.click('#g-go'); await p.waitForSelector('#r-title');
  assert.equal(await p.inputValue('#r-title'), 'MEGA GIVEAWAY: Win $500');
  assert.match(await p.inputValue('#r-dl'), /^2027-12-25T20:00$/); await wait(500); await shot('02-review');
  assert.ok((await p.locator('.sheet .chip').count()) >= 6);
  await p.click('.sheet .chip button >> nth=1'); // remove one
  await p.click('#r-save'); await p.waitForSelector('.hero'); assert.match(p.url(), /#\/giveaways\//); await wait(900); await shot('03-detail');
});
await step('checklist ticks, referral stepper, progress', async () => {
  const total = await p.locator('.req').count();
  await p.click('[role=checkbox] >> nth=0'); await wait(150);
  assert.match(await p.textContent('.hero'), new RegExp(`1 of ${total} steps`));
  for (let i = 0; i < 3; i++) await p.click('[data-act=req-step][data-d="1"]');
  assert.match(await p.textContent('.hero'), new RegExp(`2 of ${total} steps`));
  await p.click('[data-act=req-step][data-d="-1"]'); assert.match(await p.textContent('.hero'), new RegExp(`1 of ${total} steps`));
  await p.click('[data-act=req-step][data-d="1"]');
});
await step('custom step with link, open links one at a time', async () => {
  await p.fill('form[data-form=add-req] input', 'Follow https://example.com/page'); await p.click('form[data-form=add-req] button');
  await p.waitForSelector('text=Follow https://example.com/page'); 
  const [pop] = await Promise.all([ctx.waitForEvent('page'), p.click('[data-act=open-next]')]);
  assert.ok(pop, 'link opened in a new tab'); await pop.close();
  assert.match(await p.textContent('[data-act=open-next]'), /Open next link \(2 of/);
});
await step('outcome, notes persist after reload', async () => {
  await p.click('[data-act=set-outcome][data-v=won]'); await p.fill('textarea[data-notes]', 'claim with admin'); await p.locator('textarea[data-notes]').blur(); await wait(200);
  await p.reload(); await p.waitForSelector('.hero');
  assert.equal(await p.getAttribute('[data-v=won]', 'aria-checked'), 'true'); assert.equal(await p.inputValue('textarea[data-notes]'), 'claim with admin');
});
await step('edit giveaway title', async () => {
  await p.click('[data-act=edit-giveaway]'); await p.fill('#x-title', 'Renamed giveaway'); await p.click('#x-save'); await p.waitForSelector('h1:has-text("Renamed giveaway")');
});
await step('accounts: label only is shown as not verified, Telegram disabled', async () => {
  await p.click('nav a[data-nav=accounts]'); await p.waitForSelector('.empty'); await p.click('.empty .btn');
  assert.ok(await p.locator('#a-tg').isDisabled()); await p.fill('#a-label', 'Main'); await p.click('#a-save'); await p.waitForSelector('.acct');
  assert.match(await p.textContent('.acct'), /Not verified/); assert.ok(!/Verified by Telegram/.test(await p.textContent('.acct')));
  assert.ok(await p.locator('[data-act=verify-account]').isDisabled()); await wait(700); await shot('04-accounts');
  await p.click('[data-act=edit-account]'); await p.fill('#e-label', 'Main renamed'); await p.click('#e-save'); await p.waitForSelector('h3:has-text("Main renamed")');
});
await step('assign account, activity log records events', async () => {
  await p.click('nav a[data-nav=giveaways]'); await p.click('.gcard'); await p.click('[data-act=edit-giveaway]'); await p.selectOption('#x-acc', { label: 'Main renamed' }); await p.click('#x-save'); await p.waitForSelector('.sub:has-text("Main renamed")');
  await p.click('nav a[data-nav=activity]'); await p.waitForSelector('.act-i'); const t = await p.textContent('#main');
  for (const s of ['Added giveaway', 'Marked done', 'Recorded "Won"', 'Added account label', 'Renamed account']) assert.ok(t.includes(s), s); await wait(700); await shot('05-activity');
});
await step('settings: dark theme applies and persists, slider moves', async () => {
  await p.click('nav a[data-nav=settings]'); await p.click('[data-act=theme][data-v=dark]'); await wait(450);
  assert.equal(await p.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(0, 0, 0)'); await shot('06-settings-dark');
  await p.locator('#rh').fill('48'); assert.match(await p.textContent('#rh-val'), /48 hours/); await wait(900);
  await p.reload(); await p.waitForSelector('.seg');
  assert.equal(await p.evaluate(() => document.documentElement.dataset.theme), 'dark'); assert.equal(await p.inputValue('#rh'), '48');
  await p.click('[data-act=theme][data-v=light]'); await wait(400);
  assert.equal(await p.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(255, 255, 255)');
});
await step('telegram reminders cannot be switched on without the backend', async () => { assert.ok(await p.locator('[data-k=notify_telegram]').isDisabled()); });
await step('export then import round trip', async () => {
  const [dl] = await Promise.all([p.waitForEvent('download'), p.click('[data-act=export]')]);
  const f = await dl.path(); const data = JSON.parse(fs.readFileSync(f, 'utf8')); assert.equal(data.app, 'earn-loop'); assert.equal(data.giveaways.length, 1); assert.equal(data.giveaways[0].outcome, 'won');
  await p.setInputFiles('#import-file', f); await p.waitForSelector('#cf-ok'); await p.click('#cf-ok'); await p.waitForSelector('.toast:has-text("Imported 1")');
  await p.click('nav a[data-nav=giveaways]'); await p.waitForSelector('.gcard'); assert.equal(await p.locator('.gcard').count(), 2);
  await p.setInputFiles('#import-file', { name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('{"nope":1}') }); await p.waitForSelector('.toast.error:has-text("not an Earn Loop export")');
});
await step('delete giveaway with confirmation, then clear all', async () => {
  await p.click('.gcard >> nth=0'); await p.click('[data-act=delete-giveaway]'); await p.waitForSelector('#cf-ok'); await p.click('#cf-ok'); await p.waitForSelector('.gcard'); assert.equal(await p.locator('.gcard').count(), 1);
  await p.click('nav a[data-nav=settings]'); await p.click('[data-act=clear]'); await p.click('#cf-ok'); await p.waitForSelector('.toast:has-text("cleared")');
  await p.click('nav a[data-nav=home]'); await p.waitForSelector('text=Get started');
});
await step('guided run: open, confirm, skip, referral count, finish', async () => {
  await p.click('nav a[data-nav=giveaways]'); await p.click('#fab'); await p.waitForSelector('#g-text');
  await p.fill('#g-text', 'Run test\nJoin @run_chan_one\nStart @run_reward_bot\nInvite 2 friends\nShare this post'); await p.click('#g-go'); await p.waitForSelector('#r-title'); await p.click('#r-save'); await p.waitForSelector('[data-act=run]');
  await p.click('[data-act=run]'); await p.waitForSelector('#run-main'); assert.match(await p.textContent('.sheet:has(#run-main)'), /Step 1 of 4/); assert.match(await p.textContent('#run-main'), /Open channel in Telegram/);
  const [pop] = await Promise.all([ctx.waitForEvent('page'), p.click('#run-main')]); await pop.close();
  assert.match(await p.textContent('#run-main'), /I did it, next/); await p.click('#run-main'); await p.waitForSelector('text=Step 2 of 4');
  await p.click('#run-skip'); await p.waitForSelector('text=Step 3 of 4'); assert.match(await p.textContent('#run-main'), /I did it \(1 of 2\)/);
  await p.click('#run-main'); await p.waitForSelector('text=(2 of 2)'); await p.click('#run-main'); await p.waitForSelector('text=Step 4 of 4'); await p.click('#run-main'); await p.waitForSelector('text=All steps handled');
  await p.click('.sheet:has-text("All steps handled") [data-close] >> nth=-1'); await wait(400);
  assert.match(await p.textContent('.hero'), /3 of 4 steps/);
});
await step('keyboard: Escape closes sheets; no script errors', async () => { await p.click('nav a[data-nav=home]'); await p.click('#fab'); await p.waitForSelector('[data-q=g]'); await p.keyboard.press('Escape'); await p.waitForSelector('.sheet', { state: 'detached' }); await p.click('nav a[data-nav=giveaways]'); await p.click('#fab'); await p.waitForSelector('.sheet'); await p.keyboard.press('Escape'); await p.waitForSelector('.sheet', { state: 'detached' }); assert.deepEqual(errors.filter(e => !/Failed to load resource/.test(e)), []); });

// responsive checks
await step('no horizontal scroll on phone, tablet, desktop; nav layout adapts', async () => {
  for (const [w, h] of [[360, 740], [390, 844], [768, 1024], [1280, 800]]) {
    await p.setViewportSize({ width: w, height: h }); await p.goto(base + '#/home'); await p.waitForSelector('.tiles'); await wait(300);
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `overflow at ${w}`);
    const r = await p.evaluate(() => { const n = document.getElementById('nav').getBoundingClientRect(); return { w: n.width, h: n.height, x: n.x }; });
    if (w >= 1000) assert.ok(r.h > r.w, 'vertical rail on desktop'); else assert.ok(r.w > r.h, 'bottom pill on mobile');
  }
  await p.setViewportSize({ width: 1280, height: 800 }); await wait(500); await shot('07-desktop-home');
});
await b.close(); srv.close(); console.log(`\n${ok} UI steps passed${process.exitCode ? ', with failures above' : ''}`);
