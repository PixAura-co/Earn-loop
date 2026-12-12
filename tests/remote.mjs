// Tests the Supabase code path with an in-browser fake of supabase-js that enforces the column
// grants from schema.sql (browsers may only write the label of an account). Run: node tests/remote.mjs
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import assert from 'node:assert/strict'; import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let chromium; try { ({ chromium } = require('playwright')); } catch { ({ chromium } = require(path.join(process.env.NODE_PATH || '', 'playwright'))); }
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const page0 = fs.readFileSync(path.join(root, 'index.html'), 'utf8').replace('__SUPABASE_URL__', 'https://fake.supabase.co').replace('__SUPABASE_ANON_KEY__', 'anon-key-for-tests');
const FAKE = `(() => {
  const K = 'fake-sb'; const load = () => JSON.parse(localStorage.getItem(K) || '{"t":{"el_settings":[],"el_tg_accounts":[],"el_giveaways":[],"el_activity":[]},"user":null,"pw":{}}');
  const save = d => localStorage.setItem(K, JSON.stringify(d));
  const id = () => 'u' + Math.random().toString(36).slice(2, 10);
  const COL = { el_tg_accounts: { insert: ['label'], update: ['label'] } };
  window.__calls = [];
  const q = (table) => {
    const st = { op: 'select', filters: [], order: null, limit: null, body: null, one: null, ret: false };
    const run = () => { const d = load(), rows = d.t[table]; let out;
      const match = r => st.filters.every(([k, v]) => r[k] === v);
      if (!d.user) return { data: null, error: { message: 'not signed in' } };
      const mine = rows.filter(r => r.owner_id === d.user.id);
      if (st.op === 'insert') { const arr = Array.isArray(st.body) ? st.body : [st.body];
        for (const b of arr) { const allowed = COL[table] && COL[table].insert; if (allowed) for (const k of Object.keys(b)) if (!allowed.includes(k)) return { data: null, error: { message: 'permission denied for column ' + k } }; }
        out = arr.map(b => ({ id: id(), owner_id: d.user.id, created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...(table === 'el_tg_accounts' ? { status: 'unverified', tg_sub: null, bot_access: false, bot_verified_at: null, picture_url: null, name: null, username: null, verified_at: null } : {}), ...(table === 'el_giveaways' ? { outcome: 'pending', notes: '' } : {}), ...b })); rows.push(...out); save(d); }
      else if (st.op === 'update') { const allowed = COL[table] && COL[table].update; if (allowed) for (const k of Object.keys(st.body)) if (!allowed.includes(k)) return { data: null, error: { message: 'permission denied for column ' + k } };
        out = mine.filter(match); out.forEach(r => Object.assign(r, st.body, { updated_at: new Date().toISOString() })); save(d); }
      else if (st.op === 'upsert') { const ex = mine.find(r => r.owner_id === st.body.owner_id); if (ex) Object.assign(ex, st.body); else rows.push({ ...st.body }); out = [st.body]; save(d); }
      else if (st.op === 'delete') { const before = rows.length; d.t[table] = rows.filter(r => !(r.owner_id === d.user.id && match(r))); out = []; save(d); }
      else { out = mine.filter(match); if (st.order) out = out.slice().sort((a, b) => (a[st.order[0]] > b[st.order[0]] ? 1 : -1) * (st.order[1] ? 1 : -1)); if (st.limit) out = out.slice(0, st.limit); }
      if (st.one === 'single') { if (out.length !== 1) return { data: null, error: { message: 'expected one row' } }; return { data: out[0], error: null }; }
      if (st.one === 'maybe') return { data: out[0] || null, error: null };
      return { data: st.op === 'select' || st.ret ? out : null, error: null }; };
    const b = { select() { if (st.op !== 'select') st.ret = true; return b; }, insert(x) { st.op = 'insert'; st.body = x; return b; }, update(x) { st.op = 'update'; st.body = x; return b; }, upsert(x) { st.op = 'upsert'; st.body = x; return b; }, delete() { st.op = 'delete'; return b; },
      eq(k, v) { st.filters.push([k, v]); return b; }, order(k, o) { st.order = [k, !o || o.ascending !== false]; return b; }, limit(n) { st.limit = n; return b; }, single() { st.one = 'single'; return b; }, maybeSingle() { st.one = 'maybe'; return b; },
      then(res, rej) { return Promise.resolve().then(run).then(res, rej); } };
    return b; };
  window.supabase = { createClient() { return {
    auth: {
      async getSession() { const d = load(); return { data: { session: d.user ? { user: d.user } : null } }; },
      onAuthStateChange() {},
      async signInWithPassword({ email, password }) { const d = load(); if (d.pw[email] !== password) return { data: {}, error: { message: 'Invalid login credentials' } }; d.user = { id: 'user-' + email, email }; save(d); return { data: { session: { user: d.user } }, error: null }; },
      async signUp({ email, password }) { const d = load(); d.pw[email] = password; d.user = { id: 'user-' + email, email }; save(d); return { data: { session: { user: d.user } }, error: null }; },
      async signOut() { const d = load(); d.user = null; save(d); } },
    from: q,
    functions: { async invoke(name, { body }) { window.__calls.push(body.action); const d = load(); if (!d.user) return { error: { message: 'x', context: { json: async () => ({ error: 'Sign-in required' }) } } };
      const fail = m => ({ data: null, error: { message: m, context: { json: async () => ({ error: m }) } } });
      switch (body.action) {
        case 'status': return { data: { login: true, bot: true } };
        case 'auth-start': if (!body.redirect_uri.startsWith('http://localhost')) return fail('This address is not registered for Telegram login'); localStorage.setItem('fake-pending', JSON.stringify(body)); return { data: { url: body.redirect_uri + '?code=CODE1&state=STATE1' } };
        case 'auth-callback': { if (body.state !== 'STATE1') return fail('Login session not found or already used. Start again.'); const p = JSON.parse(localStorage.getItem('fake-pending')); localStorage.removeItem('fake-pending');
          const acc = { id: id(), owner_id: d.user.id, label: p.label || 'Ada Lovelace', status: 'verified', tg_sub: '777', tg_user_id: 777, name: 'Ada Lovelace', username: 'ada', picture_url: null, bot_access: !!p.bot_access, bot_verified_at: null, verified_at: new Date().toISOString(), created_at: new Date().toISOString() };
          d.t.el_tg_accounts.push(acc); d.t.el_activity.push({ id: id(), owner_id: d.user.id, type: 'account_added', level: 'info', message: 'Verified and added Telegram account @ada', created_at: new Date().toISOString() }); save(d); return { data: { account: acc, created: true } }; }
        case 'fetch-post': if (!/t\\.me\\/\\w+\\/\\d+/.test(body.url)) return fail('Only public channel post links like t.me/channel/123 can be read'); return { data: { title: 'Promo channel', text: 'Weekly drop\\nJoin @promo_chan\\nEnds 30 Dec 2027', url: body.url } };
        case 'send-test': { const a = d.t.el_tg_accounts.find(x => x.id === body.account_id); if (window.__failSend) return fail('Forbidden: bot can\\'t initiate conversation with a user'); a.bot_verified_at = new Date().toISOString(); save(d); return { data: { ok: true, bot_verified_at: a.bot_verified_at } }; }
      } return fail('Unknown action'); } } }; } };
})();`;
const srv = http.createServer((q, r) => { const u = q.url.split('?')[0];
  if (u === '/' || u === '/index.html') { r.writeHead(200, { 'content-type': 'text/html' }); return r.end(page0); }
  const f = path.join(root, u); fs.readFile(f, (e, d) => { if (e) { r.writeHead(404); r.end(); } else { r.writeHead(200, { 'content-type': u.endsWith('.json') ? 'application/json' : u.endsWith('.js') ? 'text/javascript' : 'application/octet-stream' }); r.end(d); } }); }).listen(0);
const base = `http://localhost:${srv.address().port}/`;
const b = await chromium.launch(); const ctx = await b.newContext({ viewport: { width: 390, height: 844 } });
await ctx.route(/supabase(\.min)?\.js|@supabase\/supabase-js@/, r => r.fulfill({ contentType: 'text/javascript', body: FAKE }));
const p = await ctx.newPage(); const errors = []; p.on('pageerror', e => errors.push(e.message));
let ok = 0; const step = async (n, f) => { try { await f(); ok++; console.log('ok   ' + n); } catch (e) { console.error('FAIL ' + n + '\n' + e.message); process.exitCode = 1; } };
const wait = ms => p.waitForTimeout(ms);
await p.goto(base); await p.waitForSelector('.auth');

await step('auth screen shown when signed out; nav hidden', async () => { assert.ok(!(await p.locator('#nav').isVisible())); });
await step('wrong password shows an error', async () => { await p.fill('[name=email]', 'a@b.co'); await p.fill('[name=pw]', 'wrongwrong'); await p.click('button[type=submit]'); await p.waitForSelector('.err:has-text("Invalid login")'); });
await step('create account and land on Home with backend ready', async () => { await p.click('[data-act=auth-switch]'); await p.fill('[name=email]', 'a@b.co'); await p.fill('[name=pw]', 'password123'); await p.click('button[type=submit]'); await p.waitForSelector('.tiles'); assert.ok(!/Preview mode/.test(await p.textContent('#main'))); });
await step('read a public post, extract, save giveaway to the database', async () => {
  await p.click('nav a[data-nav=giveaways]'); await p.click('.empty .btn'); await p.fill('#g-url', 'https://t.me/promo/12'); await p.click('#g-go'); await p.waitForSelector('#r-title');
  assert.equal(await p.inputValue('#r-title'), 'Weekly drop'); assert.match(await p.inputValue('#r-dl'), /^2027-12-30T23:59$/); await p.click('#r-save'); await p.waitForSelector('.hero');
  await p.reload(); await p.waitForSelector('.hero'); assert.match(await p.textContent('h1'), /Weekly drop/);
});
await step('private or invalid link shows the server message, nothing saved', async () => { await p.click('nav a[data-nav=giveaways]'); await p.click('[data-act=add-giveaway] >> nth=0').catch(() => {}); await p.click('#fab'); await p.fill('#g-url', 'https://t.me/+secret'); await p.click('#g-read'); await p.waitForSelector('#g-err:has-text("public channel post")'); await p.keyboard.press('Escape'); });
await step('label-only account is stored as unverified and shows no profile', async () => { await p.click('nav a[data-nav=accounts]'); await p.click('#fab'); await p.fill('#a-label', 'Backup'); await p.click('#a-save'); await p.waitForSelector('.acct'); assert.match(await p.textContent('.acct'), /Not verified/); });
await step('Telegram login: preview, redirect, callback verifies and shows profile', async () => {
  await p.click('#fab'); await p.fill('#a-label', 'Main'); await p.click('#a-tg'); await p.waitForSelector('#v-go'); assert.match(await p.textContent('.sheet:has(#v-go)'), /Never shared: your phone number, password/);
  await p.click('#v-bot'); await Promise.all([p.waitForURL(/#\/accounts|accounts/, { timeout: 15000 }).catch(() => {}), p.click('#v-go')]); await p.waitForSelector('.acct >> text=Verified by Telegram on', { timeout: 15000 });
  assert.ok(!/code=|state=/.test(p.url()), 'one-time params removed from the address bar'); assert.match(await p.textContent('#main'), /@ada/); assert.match(await p.textContent('#main'), /Reminders allowed/);
});
await step('replaying the callback fails safely', async () => { await p.goto(base + '?code=CODE1&state=WRONG'); await p.waitForSelector('.toast.error:has-text("already used")'); assert.ok(!/state=/.test(p.url())); });
await step('cancelled Telegram login is reported', async () => { await p.goto(base + '?error=access_denied'); await p.waitForSelector('.toast.error:has-text("cancelled")'); });
await step('reminders: test message needs a verified account, then enables the toggle', async () => {
  await p.click('nav a[data-nav=settings]'); assert.ok(await p.locator('[data-k=notify_telegram]').isDisabled());
  await p.click('[data-act=test-telegram]'); await p.waitForSelector('#t-go'); await p.evaluate(() => { window.__failSend = true; }); await p.click('#t-go'); await p.waitForSelector('#t-err:has-text("can\'t initiate")'); assert.match(await p.textContent('#t-go'), /Retry/);
  await p.evaluate(() => { window.__failSend = false; }); await p.click('#t-go'); await p.waitForSelector('.toast:has-text("Test message sent")'); await wait(300);
  assert.ok(await p.locator('[data-k=notify_telegram]').isEnabled()); await p.click('[data-k=notify_telegram]'); await wait(200);
  await p.reload(); await p.waitForSelector('.seg'); assert.equal(await p.getAttribute('[data-k=notify_telegram]', 'aria-checked'), 'true');
});
await step('browser cannot write verified fields (grants enforced by the fake)', async () => {
  const r = await p.evaluate(async () => { const c = window.supabase.createClient(); const a = await c.from('el_tg_accounts').insert({ label: 'x', status: 'verified' }).select().single(); const u = await c.from('el_tg_accounts').update({ status: 'verified' }).eq('label', 'Backup'); return [a.error && a.error.message, u.error && u.error.message]; });
  assert.match(r[0], /permission denied/); assert.match(r[1], /permission denied/);
});
await step('activity includes server and client events', async () => { await p.click('nav a[data-nav=activity]'); await p.waitForSelector('.act-i'); const t = await p.textContent('#main'); assert.ok(t.includes('Verified and added Telegram account @ada')); assert.ok(t.includes('Added giveaway')); });
await step('disconnect an account; giveaways stay', async () => { await p.click('nav a[data-nav=accounts]'); await p.click('[data-act=disconnect-account] >> nth=0'); await p.click('#cf-ok'); await p.waitForSelector('.toast:has-text("disconnected")'); await p.click('nav a[data-nav=giveaways]'); await p.waitForSelector('.gcard'); assert.equal(await p.locator('.gcard').count(), 1); });
await step('data survives sign out and sign in; clear all empties the database', async () => {
  await p.click('nav a[data-nav=settings]'); await p.click('[data-act=signout]'); await p.waitForSelector('.auth'); await p.fill('[name=email]', 'a@b.co'); await p.fill('[name=pw]', 'password123'); await p.click('button[type=submit]'); await p.waitForSelector('#nav a[aria-current=page]');
  await p.click('nav a[data-nav=giveaways]'); await p.waitForSelector('.gcard'); assert.equal(await p.locator('.gcard').count(), 1);
  await p.click('nav a[data-nav=settings]'); await p.click('[data-act=clear]'); await p.click('#cf-ok'); await p.waitForSelector('.toast:has-text("cleared")');
  const left = await p.evaluate(() => { const d = JSON.parse(localStorage.getItem('fake-sb')); return Object.values(d.t).reduce((n, a) => n + a.length, 0); }); assert.equal(left, 0);
});
await step('no script errors', async () => assert.deepEqual(errors, []));
await b.close(); srv.close(); console.log(`\n${ok} remote-path steps passed${process.exitCode ? ', with failures above' : ''}`);
