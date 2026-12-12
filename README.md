# Earn Loop V3

A Telegram giveaway companion with an Apple-inspired interface. Paste a giveaway post (or a public channel link), get a checklist, work through it, record the result.

- **Frontend:** one file, `index.html` (no build step). Hosted free on GitHub Pages, or drop it on Netlify.
- **Backend:** Supabase (Postgres with row level security, email sign-in, one Edge Function).
- **Telegram:** the official Log in with Telegram (OpenID Connect) for verifying accounts, the Bot API for optional reminders, and Telegram's public embed for reading public channel posts.
- **Android:** a thin Capacitor shell built by GitHub Actions that loads the hosted site.

Without Supabase configured the app runs in **preview mode**: everything works except Telegram verification, reading links and Telegram reminders, and data stays in the browser.

## What Telegram supports, and what Earn Loop therefore does

| Feature | Supported by Telegram | In Earn Loop |
|---|---|---|
| Verify that you own an account | Yes, OpenID Connect login (`openid profile`) | Accounts show **Verified** only after the server validates Telegram's signed ID token |
| Name, username, photo | Yes, from the ID token | Shown on verified accounts |
| Message you from a bot | Yes, with the `telegram:bot_access` scope | Optional deadline reminders, with a test message and explicit permission |
| Read a public channel post | Yes, via the public embed | "Read post" in Add giveaway |
| Join channels, follow, refer for you | **No** (and it would break giveaway rules) | Not built. Links open one at a time, only when you tap |
| Confirm you finished a step | **No** | Ticks are labelled as your own record |

Earn Loop never asks for a Telegram password, login code or session string.

## Deploy

You need a free [Supabase](https://supabase.com) project, a Telegram bot, and this repo on GitHub.

### 1. Database
(Already applied to the connected Supabase project. Tables are prefixed `el_` so they sit safely beside other apps.) Otherwise open the Supabase SQL editor and run `supabase/schema.sql`. It creates the tables, row level security and column grants. Browsers can only write an account's label. Verified fields can only be written by the Edge Function.

In Authentication settings set **Site URL** to your site address (step 4). For a quick start, turn off "Confirm email".

### 2. Telegram bot and login
1. In Telegram open [@BotFather](https://t.me/botfather), create a bot with `/newbot`, and keep the bot token.
2. Open the BotFather mini app, choose the bot, then **Login Widget**. Switch to **OpenID Connect Login**. This replaces the legacy widget on that bot.
3. Under **Allowed URLs** add your site address exactly as you will use it, for example `https://YOURNAME.github.io/earn-loop/` (including the trailing slash). Save the **Client ID** and **Client Secret** it shows.

### 3. Edge Function
```bash
npm i -g supabase
supabase login
supabase link --project-ref YOUR_PROJECT_REF
supabase functions deploy earnloop-tg --no-verify-jwt   # already deployed to the connected project
supabase secrets set \
  TG_CLIENT_ID=... TG_CLIENT_SECRET=... \
  APP_URL=https://YOURNAME.github.io/earn-loop/ \
  TG_BOT_TOKEN=... CRON_SECRET=$(openssl rand -hex 24)
```
`--no-verify-jwt` is intentional: the function checks the Supabase session itself, and the reminder job uses `CRON_SECRET`.

| Secret | Required | Purpose |
|---|---|---|
| `TG_CLIENT_ID`, `TG_CLIENT_SECRET` | For Telegram login | From BotFather, Login Widget |
| `APP_URL` | For Telegram login | The exact redirect address registered above. Also sets the allowed CORS origin |
| `ALLOWED_REDIRECTS` | No | Extra comma separated addresses, for example `http://localhost:8080/` while testing |
| `TG_BOT_TOKEN` | For reminders | Token of the **same** bot as the Client ID |
| `CRON_SECRET` | For reminders | Shared secret for the scheduled job |

`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are provided to functions automatically. The service role key never goes in the frontend.

Optional reminder schedule: enable `pg_cron` and `pg_net`, then uncomment and fill in the `cron.schedule` block at the bottom of `schema.sql`.

### 4. Website on GitHub Pages
1. Push this repo to GitHub (branch `main`).
2. **Settings > Pages > Source: GitHub Actions**.
3. The workflow already defaults to the connected Supabase project. To point at another one, add Actions variables `SUPABASE_URL` and `SUPABASE_ANON_KEY` (the anon key is public by design).
4. Push or run the **Deploy website** workflow. The site appears at `https://YOURNAME.github.io/REPO/`.

Using Netlify instead: edit the two `__SUPABASE_...__` values at the top of the script in `index.html`, then upload the file with `manifest.json`, `sw.js` and the icons.

### 5. Android APK
Run the **Build Android APK** workflow (it also runs after each site deploy). It publishes a debug-signed `earn-loop.apk` to a release called `latest`:

`https://github.com/YOURNAME/REPO/releases/latest/download/earn-loop.apk`

Open that link on the phone and allow installs from the browser. The app loads the live site, so Telegram login works inside it. The site is also installable as a PWA from Chrome (Menu > Install app).

## Tests
```bash
npm i && npx playwright install chromium
npm test
```
- `tests/unit.mjs`: requirement and deadline extraction, ID token verification against a real RSA key (tampering, wrong issuer/audience, expiry, nonce, `alg: none`, key rotation), public post parsing.
- `tests/ui.mjs`: full journeys in preview mode at several screen sizes.
- `tests/remote.mjs`: the Supabase path against an in-browser fake that enforces the column grants from `schema.sql`.

## Not yet verified against live services
The code follows Telegram's published documentation, but these were **not** run against the real Telegram, Supabase or GitHub services from the build environment:
- the live Telegram login round trip (the token exchange and `aud`/`nonce` handling are covered by unit tests with a generated key, not Telegram's own tokens),
- delivery of Telegram reminders and the scheduled job,
- reading a real public post (the parser is tested on sample markup of Telegram's embed),
- the GitHub Actions workflows and the Android build.

Do one login, one test message and one post read after deploying, and check the Actions tab for the first runs.

## Limitations
- Requirement extraction is heuristic. Always review the list before saving.
- Telegram cannot tell apps whether you completed a step, so progress is self-reported.
- Only public channel posts can be read from a link. Groups, private channels and media-only posts need pasted text.
- Browser notifications only fire while the app is open. Telegram reminders need the scheduled job.
- Import adds giveaways only. Accounts must be verified again.
- The APK is debug-signed and uses a default icon. Publishing to the Play Store needs a release signing key.

Earn Loop is not affiliated with or endorsed by Telegram.
