-- Earn Loop V3 database schema (Supabase / Postgres)
-- Run this whole file once in the Supabase SQL editor.
-- It is safe to re-run: objects use "if not exists" and policies are dropped first.

create extension if not exists pgcrypto;

create or replace function public.el_set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;

-- ---------------------------------------------------------------------------
-- settings: one row per workspace
-- ---------------------------------------------------------------------------
create table if not exists public.el_settings (
  owner_id        uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  theme           text not null default 'system' check (theme in ('light','dark','system')),
  notify_in_app   boolean not null default true,
  notify_telegram boolean not null default false,
  reminder_hours  integer not null default 24 check (reminder_hours between 1 and 168),
  updated_at      timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- tg_accounts: Telegram accounts the workspace owner has added.
-- A row is "verified" only when the server has validated a Telegram ID token.
-- Browsers can create "unverified" label-only rows, and nothing else.
-- ---------------------------------------------------------------------------
create table if not exists public.el_tg_accounts (
  id              uuid primary key default gen_random_uuid(),
  owner_id        uuid not null default auth.uid() references auth.users(id) on delete cascade,
  label           text not null check (char_length(label) between 1 and 60),
  status          text not null default 'unverified' check (status in ('unverified','verified')),
  tg_sub          text,
  tg_user_id      bigint,
  name            text,
  username        text,
  picture_url     text,
  bot_access      boolean not null default false,
  bot_verified_at timestamptz,
  verified_at     timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint verified_has_sub check (status = 'unverified' or tg_sub is not null)
);
create unique index if not exists el_tg_accounts_owner_sub
  on public.el_tg_accounts (owner_id, tg_sub) where tg_sub is not null;
create index if not exists el_tg_accounts_owner on public.el_tg_accounts (owner_id);

-- ---------------------------------------------------------------------------
-- giveaways
-- ---------------------------------------------------------------------------
create table if not exists public.el_giveaways (
  id            uuid primary key default gen_random_uuid(),
  owner_id      uuid not null default auth.uid() references auth.users(id) on delete cascade,
  account_id    uuid references public.el_tg_accounts(id) on delete set null,
  title         text not null check (char_length(title) between 1 and 160),
  source_text   text not null default '' check (char_length(source_text) <= 20000),
  source_url    text check (source_url is null or char_length(source_url) <= 500),
  outcome       text not null default 'pending' check (outcome in ('pending','won','lost','ineligible')),
  deadline      timestamptz,
  requirements  jsonb not null default '[]'::jsonb check (jsonb_typeof(requirements) = 'array'),
  notes         text not null default '' check (char_length(notes) <= 4000),
  reminded_at   timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index if not exists el_giveaways_owner on public.el_giveaways (owner_id, created_at desc);
create index if not exists el_giveaways_due on public.el_giveaways (deadline) where outcome = 'pending';

-- ---------------------------------------------------------------------------
-- activity log
-- ---------------------------------------------------------------------------
create table if not exists public.el_activity (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  type        text not null check (char_length(type) <= 40),
  level       text not null default 'info' check (level in ('info','warn','error')),
  message     text not null check (char_length(message) <= 500),
  meta        jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);
create index if not exists el_activity_owner on public.el_activity (owner_id, created_at desc);

-- ---------------------------------------------------------------------------
-- tg_auth_states: short-lived PKCE and CSRF state for Telegram login.
-- Only the Edge Function (service role) can touch this table.
-- ---------------------------------------------------------------------------
create table if not exists public.el_tg_auth_states (
  state         text primary key,
  user_id       uuid not null references auth.users(id) on delete cascade,
  code_verifier text not null,
  nonce         text not null,
  redirect_uri  text not null,
  label         text,
  account_id    uuid,
  bot_access    boolean not null default false,
  created_at    timestamptz not null default now()
);

-- updated_at triggers
drop trigger if exists trg_settings_updated on public.el_settings;
create trigger trg_settings_updated before update on public.el_settings
  for each row execute function public.el_set_updated_at();
drop trigger if exists trg_accounts_updated on public.el_tg_accounts;
create trigger trg_accounts_updated before update on public.el_tg_accounts
  for each row execute function public.el_set_updated_at();
drop trigger if exists trg_giveaways_updated on public.el_giveaways;
create trigger trg_giveaways_updated before update on public.el_giveaways
  for each row execute function public.el_set_updated_at();

-- ---------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------
alter table public.el_settings       enable row level security;
alter table public.el_tg_accounts    enable row level security;
alter table public.el_giveaways      enable row level security;
alter table public.el_activity       enable row level security;
alter table public.el_tg_auth_states enable row level security; -- no policies on purpose

-- Start from zero privileges, then grant only what the app needs.
revoke all on public.el_settings, public.el_tg_accounts, public.el_giveaways, public.el_activity, public.el_tg_auth_states
  from anon, authenticated;

grant select, insert, update, delete on public.el_settings  to authenticated;
grant select, insert, update, delete on public.el_giveaways to authenticated;
grant select, insert, delete          on public.el_activity  to authenticated;

-- Accounts: browsers may read, delete, add label-only rows, and rename.
-- Verified fields can only be written by the Edge Function.
grant select, delete on public.el_tg_accounts to authenticated;
grant insert (label) on public.el_tg_accounts to authenticated;
grant update (label) on public.el_tg_accounts to authenticated;

drop policy if exists settings_own on public.el_settings;
create policy settings_own on public.el_settings for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

drop policy if exists accounts_select on public.el_tg_accounts;
create policy accounts_select on public.el_tg_accounts for select to authenticated
  using (owner_id = (select auth.uid()));
drop policy if exists accounts_insert on public.el_tg_accounts;
create policy accounts_insert on public.el_tg_accounts for insert to authenticated
  with check (owner_id = (select auth.uid()) and status = 'unverified' and tg_sub is null);
drop policy if exists accounts_update on public.el_tg_accounts;
create policy accounts_update on public.el_tg_accounts for update to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));
drop policy if exists accounts_delete on public.el_tg_accounts;
create policy accounts_delete on public.el_tg_accounts for delete to authenticated
  using (owner_id = (select auth.uid()));

drop policy if exists giveaways_own on public.el_giveaways;
create policy giveaways_own on public.el_giveaways for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (
    owner_id = (select auth.uid())
    and (
      account_id is null
      or exists (
        select 1 from public.el_tg_accounts a
        where a.id = account_id and a.owner_id = (select auth.uid())
      )
    )
  );

drop policy if exists activity_select on public.el_activity;
create policy activity_select on public.el_activity for select to authenticated
  using (owner_id = (select auth.uid()));
drop policy if exists activity_insert on public.el_activity;
create policy activity_insert on public.el_activity for insert to authenticated
  with check (owner_id = (select auth.uid()));
drop policy if exists activity_delete on public.el_activity;
create policy activity_delete on public.el_activity for delete to authenticated
  using (owner_id = (select auth.uid()));

-- ---------------------------------------------------------------------------
-- Optional: Telegram deadline reminders every 30 minutes.
-- Needs the pg_cron and pg_net extensions (Database > Extensions).
-- Replace <PROJECT_REF> and <CRON_SECRET> (same value as the CRON_SECRET function secret).
-- ---------------------------------------------------------------------------
-- select cron.schedule(
--   'earnloop-reminders',
--   '*/30 * * * *',
--   $$ select net.http_post(
--        url     := 'https://<PROJECT_REF>.supabase.co/functions/v1/earnloop-tg',
--        headers := jsonb_build_object('Content-Type','application/json','x-cron-secret','<CRON_SECRET>'),
--        body    := '{"action":"reminders"}'::jsonb
--      ) $$
-- );
