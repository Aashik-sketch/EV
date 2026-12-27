-- E.V. optional sync: one encrypted backup per user. Run in your Supabase project: SQL Editor -> New query -> Run.
-- The browser encrypts everything with your passphrase before upload, so this table only ever holds ciphertext.
create table if not exists public.ev_vault (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  ciphertext text not null check (length(ciphertext) < 20000000),
  iv         text not null,
  salt       text not null,
  version    int  not null default 3,
  updated_at timestamptz not null default now()
);

-- Row Level Security: each signed-in user can read and write only their own row. Anonymous requests see nothing.
alter table public.ev_vault enable row level security;
alter table public.ev_vault force row level security;

drop policy if exists "own row: select" on public.ev_vault;
drop policy if exists "own row: insert" on public.ev_vault;
drop policy if exists "own row: update" on public.ev_vault;
drop policy if exists "own row: delete" on public.ev_vault;
create policy "own row: select" on public.ev_vault for select to authenticated using (auth.uid() = user_id);
create policy "own row: insert" on public.ev_vault for insert to authenticated with check (auth.uid() = user_id);
create policy "own row: update" on public.ev_vault for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "own row: delete" on public.ev_vault for delete to authenticated using (auth.uid() = user_id);

revoke all on public.ev_vault from anon;
grant select, insert, update, delete on public.ev_vault to authenticated;

-- Check after running (should return 0 rows, or an error, for the anon key):
--   curl "https://YOUR-PROJECT.supabase.co/rest/v1/ev_vault?select=user_id" -H "apikey: YOUR_ANON_KEY"
