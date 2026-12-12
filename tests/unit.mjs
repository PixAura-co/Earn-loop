// Unit tests: giveaway parser, ID token verification, public post reader.
// Run: TZ=Africa/Lagos node tests/unit.mjs
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { verifyIdToken, bytesToB64url } from '../supabase/functions/tg/jwt.ts';
import { parsePostHtml, POST_URL_RE, decodeEntities } from '../supabase/functions/tg/post.ts';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const logicSrc = html.split('/*LOGIC-START*/')[1].split('/*LOGIC-END*/')[0];
const L = new Function(logicSrc + '; return { extractGiveaway, parseDeadline, safeUrl, progressOf, reqDone, sanitizeImport };')();

let pass = 0;
const t = (name, fn) => Promise.resolve().then(fn).then(() => { pass++; console.log('ok   ' + name); }, e => { console.error('FAIL ' + name + '\n' + e.stack); process.exitCode = 1; });
const NOW = new Date(2026, 11, 12, 10, 0, 0); // 12 Dec 2026 10:00 local

const SAMPLE = `🎁 MEGA GIVEAWAY: Win $500 USDT 🎁

✅ Join @alpha_news and https://t.me/beta_group
✅ Start @reward_bot
✅ Invite 5 friends to unlock your entry
✅ Like and share this post
✅ Only 18+ residents are eligible
Ends 25 December 2026 at 8pm
Winners announced 27 Dec
Questions? Contact @admin_help`;

await t('extracts joins, bot, referral, tasks, conditions', () => {
  const g = L.extractGiveaway(SAMPLE, { now: NOW });
  const by = ty => g.requirements.filter(r => r.type === ty);
  assert.equal(g.title, 'MEGA GIVEAWAY: Win $500 USDT');
  assert.deepEqual(by('join').map(r => r.text).sort(), ['Join @alpha_news', 'Join @beta_group']);
  assert.equal(by('bot')[0].text, 'Start @reward_bot');
  assert.equal(by('referral')[0].target, 5);
  assert.ok(by('task').some(r => /Like and share/.test(r.text)));
  assert.ok(by('task').some(r => r.text === 'Message @admin_help'), 'contact handle is not a join');
  assert.ok(by('condition').some(r => /18\+/.test(r.text)));
  assert.ok(g.requirements.every(r => r.done === false));
});
await t('deadline picks the end date, not the announcement date', () => {
  const d = L.parseDeadline(SAMPLE, NOW);
  assert.equal(d.getFullYear(), 2026); assert.equal(d.getMonth(), 11); assert.equal(d.getDate(), 25); assert.equal(d.getHours(), 20);
});
await t('deadline formats', () => {
  const c = (s, f) => { const d = L.parseDeadline(s, NOW); assert.ok(d, s); f(d); };
  c('Deadline: 2026-12-31 18:30', d => { assert.equal(d.getDate(), 31); assert.equal(d.getHours(), 18); assert.equal(d.getMinutes(), 30); });
  c('ends Dec 20th, 2026', d => { assert.equal(d.getDate(), 20); assert.equal(d.getHours(), 23); });
  c('closes 5/1/2027', d => { assert.equal(d.getMonth(), 0); assert.equal(d.getDate(), 5); assert.equal(d.getFullYear(), 2027); });
  c('ends in 48 hours', d => assert.equal(Math.round((d - NOW) / 36e5), 48));
  c('3 days left', d => assert.equal(Math.round((d - NOW) / 864e5), 3));
  c('ends tomorrow at 9pm', d => { assert.equal(d.getDate(), 13); assert.equal(d.getHours(), 21); });
  c('Ends 3 Jan', d => { assert.equal(d.getFullYear(), 2027); assert.equal(d.getMonth(), 0); });
  assert.equal(L.parseDeadline('no dates in here, just join the channel', NOW), null);
  assert.equal(L.parseDeadline('Ends 31 Feb 2027', NOW), null);
});
await t('does not treat emails or mid-word handles as channels', () => {
  const g = L.extractGiveaway('Join our channel\nWrite to support@example.com for help', { now: NOW });
  assert.equal(g.requirements.filter(r => r.type === 'join').length, 0);
});
await t('private invite, post and boost links', () => {
  const g = L.extractGiveaway('Join https://t.me/+AbCdEf123\nBoost https://t.me/boost/mychannel\nPost: https://t.me/mychannel/77', { now: NOW, sourceUrl: 'https://t.me/mychannel/77' });
  assert.ok(g.requirements.some(r => r.type === 'join' && /private/.test(r.text)));
  assert.ok(g.requirements.some(r => /Boost @mychannel/.test(r.text)));
  assert.ok(!g.requirements.some(r => /linked Telegram post/.test(r.text)), 'source post is skipped');
});
await t('dedupes repeated links and caps size', () => {
  const g = L.extractGiveaway('Join @same_chan\nJoin https://t.me/same_chan\nfollow @same_chan', { now: NOW });
  assert.equal(g.requirements.filter(r => r.type === 'join').length, 1);
  const big = Array.from({ length: 80 }, (_, i) => `Join @channel_${i}x`).join('\n');
  assert.equal(L.extractGiveaway(big, { now: NOW }).requirements.length, 30);
});
await t('safeUrl blocks dangerous schemes', () => {
  for (const bad of ['javascript:alert(1)', 'data:text/html,hi', 'ftp://x.y', 'file:///etc/passwd', '', null]) assert.equal(L.safeUrl(bad), null, String(bad));
  assert.equal(L.safeUrl('t.me/abc_def'), 'https://t.me/abc_def');
  assert.equal(L.safeUrl('https://example.com/x.'), 'https://example.com/x');
});
await t('progress counts referral targets', () => {
  const p = L.progressOf([{ done: true }, { done: false }, { target: 3, count: 3 }, { target: 3, count: 1 }]);
  assert.deepEqual(p, { done: 2, total: 4, pct: 50 });
  assert.deepEqual(L.progressOf([]), { done: 0, total: 0, pct: 0 });
});
await t('import sanitiser rejects bad files and cleans good ones', () => {
  assert.throws(() => L.sanitizeImport({ foo: 1 }));
  assert.throws(() => L.sanitizeImport(null));
  const r = L.sanitizeImport({ app: 'earn-loop', giveaways: [
    { title: '  Good  ', outcome: 'won', deadline: '2026-12-25T10:00:00Z', requirements: [{ text: 'Join', type: 'join', url: 'javascript:x' }, { text: '' }, { text: 'Refer', type: 'weird', target: 3, count: 1 }] },
    { title: '' }, 5] });
  assert.equal(r.giveaways.length, 1);
  assert.equal(r.giveaways[0].title, 'Good'); assert.equal(r.giveaways[0].outcome, 'won');
  assert.equal(r.giveaways[0].requirements.length, 2);
  assert.equal(r.giveaways[0].requirements[0].url, undefined);
  assert.equal(r.giveaways[0].requirements[1].type, 'task');
});

// ---- ID token verification with a real RSA key ----
const enc = o => bytesToB64url(new TextEncoder().encode(JSON.stringify(o)));
const kp = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const jwk = { ...(await crypto.subtle.exportKey('jwk', kp.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
const other = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const sign = async (payload, key = kp.privateKey, header = { alg: 'RS256', kid: 'k1', typ: 'JWT' }) => {
  const head = enc(header) + '.' + enc(payload);
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'RSASSA-PKCS1-v1_5' }, key, new TextEncoder().encode(head)));
  return head + '.' + bytesToB64url(sig);
};
const now = Math.floor(Date.now() / 1000);
const good = { iss: 'https://oauth.telegram.org', aud: '123456', sub: '999', iat: now - 5, exp: now + 3600, nonce: 'n1', name: 'Ada' };
const opts = (o = {}) => ({ issuer: 'https://oauth.telegram.org', audience: '123456', nonce: 'n1', getKeys: async () => [jwk], ...o });

await t('jwt: accepts a valid token', async () => { const c = await verifyIdToken(await sign(good), opts()); assert.equal(c.sub, '999'); });
await t('jwt: rejects tampered payload', async () => {
  const tok = (await sign(good)).split('.'); tok[1] = enc({ ...good, sub: '1' });
  await assert.rejects(verifyIdToken(tok.join('.'), opts()), /signature/);
});
await t('jwt: rejects a token signed by another key', async () => { await assert.rejects(verifyIdToken(await sign(good, other.privateKey), opts()), /signature/); });
await t('jwt: rejects wrong issuer, audience, expiry, nonce, future iat', async () => {
  await assert.rejects(verifyIdToken(await sign({ ...good, iss: 'https://evil.example' }), opts()), /issuer/);
  await assert.rejects(verifyIdToken(await sign({ ...good, aud: '1' }), opts()), /audience/);
  await assert.rejects(verifyIdToken(await sign({ ...good, exp: now - 600 }), opts()), /expired/);
  await assert.rejects(verifyIdToken(await sign({ ...good, nonce: 'x' }), opts()), /nonce/);
  await assert.rejects(verifyIdToken(await sign({ ...good, iat: now + 3600 }), opts()), /not valid yet/);
  await assert.rejects(verifyIdToken(await sign({ ...good, sub: undefined }), opts()), /subject/);
});
await t('jwt: rejects alg none, HS256 and malformed tokens', async () => {
  const none = enc({ alg: 'none' }) + '.' + enc(good) + '.';
  await assert.rejects(verifyIdToken(none, opts()), /algorithm/);
  const hs = enc({ alg: 'HS256', kid: 'k1' }) + '.' + enc(good) + '.' + bytesToB64url(new Uint8Array(32));
  await assert.rejects(verifyIdToken(hs, opts()), /algorithm/);
  await assert.rejects(verifyIdToken('a.b', opts()), /Malformed/);
  await assert.rejects(verifyIdToken('!!.!!.!!', opts()), /Malformed/);
});
await t('jwt: refetches keys once when the kid is unknown (key rotation)', async () => {
  let calls = []; 
  const c = await verifyIdToken(await sign(good), opts({ getKeys: async f => { calls.push(f); return f ? [jwk] : []; } }));
  assert.equal(c.sub, '999'); assert.deepEqual(calls, [false, true]);
});

// ---- public post reader ----
const POST = `<div class="tgme_widget_message_author accent_color"><a class="tgme_widget_message_owner_name" href="https://t.me/mychan"><span dir="auto">My &amp; Channel</span></a></div>
<div class="tgme_widget_message_text js-message_text" dir="auto">Big giveaway!<br/>Join <a href="https://t.me/mychan" target="_blank">@mychan</a> and <a href="https://example.com/win?a=1&amp;b=2">our site</a><br/><br/><br/>Ends 25 Dec &#33;</div>`;
await t('post: parses text, links, title and entities', () => {
  const r = parsePostHtml(POST, 'https://t.me/mychan/5');
  assert.equal(r.title, 'My & Channel');
  assert.match(r.text, /Big giveaway!\nJoin @mychan and our site https:\/\/example\.com\/win\?a=1&b=2\n\nEnds 25 Dec !/);
});
await t('post: returns null for media-only or empty posts', () => {
  assert.equal(parsePostHtml('<div class="tgme_widget_message_photo"></div>', 'https://t.me/mychan/5'), null);
});
await t('post: URL pattern only accepts public channel post links', () => {
  for (const ok of ['https://t.me/mychan/5', 'http://telegram.me/my_chan/123?single', 'https://www.t.me/abcde/9']) assert.ok(POST_URL_RE.test(ok), ok);
  for (const bad of ['https://t.me/+invite', 'https://t.me/mychan', 'https://evil.com/t.me/mychan/5', 'https://t.me/c/123/4', 'https://t.me/ab/5', 'file:///t.me/mychan/5']) assert.ok(!POST_URL_RE.test(bad), bad);
  assert.equal(decodeEntities('&#x41;&lt;&bogus;'), 'A<&bogus;');
});
console.log(`\n${pass} checks passed${process.exitCode ? ', with failures above' : ''}`);
