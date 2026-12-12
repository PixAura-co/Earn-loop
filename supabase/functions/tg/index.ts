// Earn Loop V3 Edge Function: Telegram login (OpenID Connect), public post reader,
// test messages and deadline reminders. Deploy with:
//   supabase functions deploy earnloop-tg --no-verify-jwt
// (the function checks the Supabase session itself, and the cron secret for reminders)
import { createClient } from "npm:@supabase/supabase-js@2";
import { bytesToB64url, verifyIdToken, type Jwk } from "./jwt.ts";
import { parsePostHtml, POST_URL_RE } from "./post.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const CLIENT_ID = Deno.env.get("TG_CLIENT_ID") ?? "";
const CLIENT_SECRET = Deno.env.get("TG_CLIENT_SECRET") ?? "";
const BOT_TOKEN = Deno.env.get("TG_BOT_TOKEN") ?? "";
const APP_URL = Deno.env.get("APP_URL") ?? "";
const EXTRA_REDIRECTS = (Deno.env.get("ALLOWED_REDIRECTS") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const CRON_SECRET = Deno.env.get("CRON_SECRET") ?? "";
const ISSUER = "https://oauth.telegram.org";

const admin = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const redirects = () => [APP_URL, ...EXTRA_REDIRECTS].filter(Boolean);
const origins = () => redirects().map((u) => { try { return new URL(u).origin; } catch { return ""; } }).filter(Boolean);

function cors(req: Request): Record<string, string> {
  const o = req.headers.get("origin") ?? "";
  const allow = origins().includes(o) ? o : (origins()[0] ?? "");
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info, x-cron-secret",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}

const json = (body: unknown, status: number, headers: Record<string, string>) =>
  new Response(JSON.stringify(body), { status, headers: { ...headers, "Content-Type": "application/json" } });

function safeEqual(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  if (!a || x.length !== y.length) return false;
  let d = 0;
  for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i];
  return d === 0;
}

const rand = (n: number) => bytesToB64url(crypto.getRandomValues(new Uint8Array(n)));

async function requireUser(req: Request) {
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) throw new HttpError(401, "Sign-in required");
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data.user) throw new HttpError(401, "Your session is not valid. Reload the app.");
  return data.user;
}

async function logActivity(owner: string, type: string, level: "info" | "warn" | "error", message: string) {
  await admin.from("el_activity").insert({ owner_id: owner, type, level, message: message.slice(0, 480) });
}

// ---- JWKS cache -----------------------------------------------------------
let jwks: { keys: Jwk[]; at: number } | null = null;
async function getKeys(force: boolean): Promise<Jwk[]> {
  if (!force && jwks && Date.now() - jwks.at < 3600_000) return jwks.keys;
  const r = await fetch(`${ISSUER}/.well-known/jwks.json`, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new HttpError(502, "Could not load Telegram signing keys");
  const j = await r.json();
  jwks = { keys: Array.isArray(j.keys) ? j.keys : [], at: Date.now() };
  return jwks.keys;
}

// ---- actions --------------------------------------------------------------
function status() {
  return { login: !!(CLIENT_ID && CLIENT_SECRET && APP_URL), bot: !!BOT_TOKEN };
}

async function authStart(userId: string, body: any) {
  if (!CLIENT_ID || !CLIENT_SECRET || !APP_URL) throw new HttpError(503, "Telegram login is not configured on the server");
  const redirectUri = String(body.redirect_uri ?? "");
  if (!redirects().includes(redirectUri)) throw new HttpError(400, "This address is not registered for Telegram login");

  const label = String(body.label ?? "").trim().slice(0, 60) || null;
  const botAccess = body.bot_access === true && !!BOT_TOKEN;

  let accountId: string | null = null;
  if (body.account_id) {
    const { data } = await admin.from("el_tg_accounts").select("id").eq("id", String(body.account_id)).eq("owner_id", userId).maybeSingle();
    if (!data) throw new HttpError(404, "Account not found");
    accountId = data.id;
  }

  await admin.from("el_tg_auth_states").delete().lt("created_at", new Date(Date.now() - 15 * 60_000).toISOString());

  const state = rand(32), verifier = rand(48), nonce = rand(16);
  const challenge = bytesToB64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  const { error } = await admin.from("el_tg_auth_states").insert({
    state, user_id: userId, code_verifier: verifier, nonce, redirect_uri: redirectUri,
    label, account_id: accountId, bot_access: botAccess,
  });
  if (error) throw new HttpError(500, "Could not start login");

  const u = new URL(`${ISSUER}/auth`);
  u.search = new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "openid profile" + (botAccess ? " telegram:bot_access" : ""),
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    nonce,
  }).toString();
  return { url: u.toString() };
}

async function authCallback(userId: string, body: any) {
  const code = String(body.code ?? ""), state = String(body.state ?? "");
  if (!code || !state || code.length > 2000 || state.length > 200) throw new HttpError(400, "Missing login details");

  const { data: st } = await admin.from("el_tg_auth_states").select("*").eq("state", state).eq("user_id", userId).maybeSingle();
  if (!st) throw new HttpError(400, "Login session not found or already used. Start again.");
  await admin.from("el_tg_auth_states").delete().eq("state", state); // one time use
  if (Date.now() - new Date(st.created_at).getTime() > 10 * 60_000) throw new HttpError(400, "Login took too long. Start again.");

  const res = await fetch(`${ISSUER}/token`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "Authorization": "Basic " + btoa(`${CLIENT_ID}:${CLIENT_SECRET}`),
    },
    body: new URLSearchParams({
      grant_type: "authorization_code", code, redirect_uri: st.redirect_uri,
      client_id: CLIENT_ID, code_verifier: st.code_verifier,
    }),
    signal: AbortSignal.timeout(10000),
  });
  const tok = await res.json().catch(() => ({}));
  if (!res.ok || !tok.id_token) {
    await logActivity(userId, "account_error", "error", "Telegram rejected the login request");
    throw new HttpError(502, "Telegram rejected the login request");
  }

  let claims: Record<string, any>;
  try {
    claims = await verifyIdToken(tok.id_token, { issuer: ISSUER, audience: CLIENT_ID, nonce: st.nonce, getKeys });
  } catch (e) {
    await logActivity(userId, "account_error", "error", "Telegram login failed verification: " + (e as Error).message);
    throw new HttpError(401, "Telegram login could not be verified");
  }

  const sub = String(claims.sub);
  const tgId = claims.id != null && Number.isFinite(Number(claims.id)) ? Number(claims.id) : null;
  const str = (v: unknown) => (typeof v === "string" && v ? v.slice(0, 300) : null);
  const now = new Date().toISOString();
  const fields: Record<string, unknown> = {
    status: "verified", tg_sub: sub, tg_user_id: tgId, name: str(claims.name),
    username: str(claims.preferred_username), picture_url: str(claims.picture), verified_at: now,
  };
  if (st.bot_access) fields.bot_access = true;

  const { data: bySub } = await admin.from("el_tg_accounts").select("*").eq("owner_id", userId).eq("tg_sub", sub).maybeSingle();
  let account: any, created = false;

  if (st.account_id) {
    const { data: target } = await admin.from("el_tg_accounts").select("*").eq("id", st.account_id).eq("owner_id", userId).maybeSingle();
    if (!target) throw new HttpError(404, "Account not found");
    if (target.tg_sub && target.tg_sub !== sub) throw new HttpError(409, "That is a different Telegram account from the one you are reconnecting");
    if (bySub && bySub.id !== target.id) throw new HttpError(409, `That Telegram account is already added as "${bySub.label}"`);
    const { data, error } = await admin.from("el_tg_accounts").update(fields).eq("id", target.id).select().single();
    if (error) throw new HttpError(500, "Could not save the account");
    account = data;
  } else if (bySub) {
    const { data, error } = await admin.from("el_tg_accounts").update(fields).eq("id", bySub.id).select().single();
    if (error) throw new HttpError(500, "Could not save the account");
    account = data;
  } else {
    const label = st.label || str(claims.name) || "Telegram account";
    const { data, error } = await admin.from("el_tg_accounts").insert({ owner_id: userId, label, ...fields }).select().single();
    if (error) throw new HttpError(500, "Could not save the account");
    account = data;
    created = true;
  }

  await logActivity(userId, created ? "account_added" : "account_verified", "info",
    `${created ? "Verified and added" : "Verified"} Telegram account ${account.username ? "@" + account.username : account.name ?? ""}`.trim());
  return { account, created };
}

async function tgSend(chatId: number, text: string) {
  if (!BOT_TOKEN) throw new Error("The bot token is not configured");
  const r = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
    signal: AbortSignal.timeout(10000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.ok) throw new Error(j.description ?? `Telegram error ${r.status}`);
}

async function sendTest(userId: string, body: any) {
  const { data: a } = await admin.from("el_tg_accounts").select("*").eq("id", String(body.account_id ?? "")).eq("owner_id", userId).maybeSingle();
  if (!a) throw new HttpError(404, "Account not found");
  if (a.status !== "verified" || !a.tg_user_id) throw new HttpError(400, "Verify this account with Telegram first");
  if (!a.bot_access) throw new HttpError(400, "Reminders were not allowed for this account. Reconnect and allow them.");
  try {
    await tgSend(a.tg_user_id, "Earn Loop test message. Telegram reminders are working for this account.");
  } catch (e) {
    await logActivity(userId, "reminder_test_failed", "warn", "Test message failed: " + (e as Error).message);
    throw new HttpError(502, (e as Error).message);
  }
  const now = new Date().toISOString();
  await admin.from("el_tg_accounts").update({ bot_verified_at: now }).eq("id", a.id);
  await logActivity(userId, "reminder_test", "info", "Test message delivered to Telegram");
  return { ok: true, bot_verified_at: now };
}

async function fetchPost(body: any) {
  const url = String(body.url ?? "").trim();
  const m = POST_URL_RE.exec(url);
  if (!m) throw new HttpError(400, "Only public channel post links like t.me/channel/123 can be read");
  const res = await fetch(`https://t.me/${m[1]}/${m[2]}?embed=1&mode=tme`, {
    headers: { "User-Agent": "Mozilla/5.0 (compatible; EarnLoop/3.0)" },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok || new URL(res.url).hostname !== "t.me") throw new HttpError(404, "Could not open that post");
  const html = (await res.text()).slice(0, 600_000);
  const info = parsePostHtml(html, `https://t.me/${m[1]}/${m[2]}`);
  if (!info) throw new HttpError(422, "No text found. The post may be private, media only or removed. Paste the text instead.");
  return info;
}

async function reminders() {
  const { data: prefs } = await admin.from("el_settings").select("owner_id, reminder_hours").eq("notify_telegram", true).limit(500);
  let sent = 0, failed = 0;
  for (const p of prefs ?? []) {
    const nowIso = new Date().toISOString();
    const until = new Date(Date.now() + p.reminder_hours * 3600_000).toISOString();
    const { data: gs } = await admin.from("el_giveaways")
      .select("id,title,deadline,requirements,account_id")
      .eq("owner_id", p.owner_id).eq("outcome", "pending").is("reminded_at", null)
      .gt("deadline", nowIso).lte("deadline", until).limit(20);
    if (!gs?.length) continue;
    const { data: accts } = await admin.from("el_tg_accounts").select("id,tg_user_id")
      .eq("owner_id", p.owner_id).eq("status", "verified").not("bot_verified_at", "is", null).not("tg_user_id", "is", null);
    if (!accts?.length) continue;
    for (const g of gs) {
      const reqs: any[] = Array.isArray(g.requirements) ? g.requirements : [];
      const open = reqs.filter((r) => (r.target ? (r.count ?? 0) < r.target : !r.done)).length;
      const hrs = Math.max(1, Math.round((new Date(g.deadline).getTime() - Date.now()) / 3600_000));
      const acct = accts.find((a) => a.id === g.account_id) ?? accts[0];
      try {
        await tgSend(acct.tg_user_id, `Earn Loop reminder\n${g.title}\nEnds in about ${hrs} hour${hrs === 1 ? "" : "s"}. ${open} of ${reqs.length} steps still open.`);
        await admin.from("el_giveaways").update({ reminded_at: new Date().toISOString() }).eq("id", g.id);
        await logActivity(p.owner_id, "reminder_sent", "info", `Telegram reminder sent for "${g.title}"`);
        sent++;
      } catch (e) {
        failed++;
        await logActivity(p.owner_id, "reminder_failed", "warn", `Reminder for "${g.title}" failed: ${(e as Error).message}`);
      }
    }
  }
  return { sent, failed };
}

// ---- entry ----------------------------------------------------------------
Deno.serve(async (req) => {
  const h = cors(req);
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: h });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405, h);
  try {
    const body = await req.json().catch(() => ({}));
    if (body.action === "reminders") {
      if (!safeEqual(req.headers.get("x-cron-secret") ?? "", CRON_SECRET)) throw new HttpError(401, "Not allowed");
      return json(await reminders(), 200, h);
    }
    const user = await requireUser(req);
    switch (body.action) {
      case "status": return json(status(), 200, h);
      case "auth-start": return json(await authStart(user.id, body), 200, h);
      case "auth-callback": return json(await authCallback(user.id, body), 200, h);
      case "send-test": return json(await sendTest(user.id, body), 200, h);
      case "fetch-post": return json(await fetchPost(body), 200, h);
      default: throw new HttpError(400, "Unknown action");
    }
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status, h);
    console.error(e);
    return json({ error: "Unexpected server error" }, 500, h);
  }
});
