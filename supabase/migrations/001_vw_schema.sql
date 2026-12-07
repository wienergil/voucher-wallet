-- ארנק שוברים (voucher wallet) schema. All objects are prefixed vw_ so they can live
-- next to the card-tracker tables without touching them. Safe to re-run.
--
-- Server never sees voucher codes / PINs / barcodes: those are AES-GCM ciphertext
-- (secret_ct) encrypted on the phone with a key derived from the family passphrase.

-- gen_random_uuid() is built into Postgres 13+.

create table if not exists public.vw_households (
  id uuid primary key,
  name text not null check (char_length(name) between 1 and 60),
  kdf_salt text not null,            -- PBKDF2 salt (not secret)
  kdf_iterations int not null check (kdf_iterations >= 100000),
  key_check text not null,           -- ciphertext of a constant, used to verify the passphrase
  created_by uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists public.vw_members (
  household_id uuid not null references public.vw_households(id) on delete cascade,
  user_id uuid not null unique references auth.users(id) on delete cascade, -- one household per user (v1)
  display_name text not null check (char_length(display_name) between 1 and 40),
  joined_at timestamptz not null default now(),
  primary key (household_id, user_id)
);

create table if not exists public.vw_invites (
  code text primary key,
  household_id uuid not null references public.vw_households(id) on delete cascade,
  created_by uuid default auth.uid() references auth.users(id) on delete set null,
  expires_at timestamptz not null default now() + interval '7 days',
  used_by uuid references auth.users(id) on delete set null,
  used_at timestamptz
);

create table if not exists public.vw_vouchers (
  id uuid primary key,
  household_id uuid not null references public.vw_households(id) on delete cascade,
  issuer text not null check (issuer in ('buyme','htz','dreamcard','tavhazahav','max','isracard','swish','multipass','tavplus','other')),
  label text not null check (char_length(label) between 1 and 80),
  secret_ct text not null check (secret_ct like 'v1.%'),   -- encrypted {code,pin,barcode,notes}
  original_amount numeric(10,2) check (original_amount >= 0),
  balance numeric(10,2) not null check (balance >= 0),
  expiry date,
  status text not null default 'active' check (status in ('active','used')),
  created_by uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_by uuid default auth.uid() references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);
create index if not exists vw_vouchers_household_idx on public.vw_vouchers (household_id, status, expiry);

create table if not exists public.vw_voucher_events (
  id uuid primary key default gen_random_uuid(),
  voucher_id uuid not null references public.vw_vouchers(id) on delete cascade,
  household_id uuid not null references public.vw_households(id) on delete cascade,
  kind text not null check (kind in ('created','spent','balance_set','used_up','restored','edited','balance_checked')),
  amount numeric(10,2),
  balance_after numeric(10,2),
  actor uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists vw_events_voucher_idx on public.vw_voucher_events (voucher_id, created_at desc);

-- ---------- helpers ----------
create or replace function public.vw_is_member(hid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from vw_members where household_id = hid and user_id = auth.uid());
$$;

create or replace function public.vw_touch() returns trigger language plpgsql as $$
begin new.updated_at := now(); new.updated_by := auth.uid(); return new; end $$;
drop trigger if exists vw_vouchers_touch on public.vw_vouchers;
create trigger vw_vouchers_touch before update on public.vw_vouchers for each row execute function public.vw_touch();

create or replace function public.vw_log_created() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into vw_voucher_events (voucher_id, household_id, kind, amount, balance_after, actor)
  values (new.id, new.household_id, 'created', new.original_amount, new.balance, coalesce(auth.uid(), new.created_by));
  return new;
end $$;
drop trigger if exists vw_vouchers_created on public.vw_vouchers;
create trigger vw_vouchers_created after insert on public.vw_vouchers for each row execute function public.vw_log_created();

-- ---------- RLS ----------
alter table public.vw_households enable row level security;
alter table public.vw_members enable row level security;
alter table public.vw_invites enable row level security;
alter table public.vw_vouchers enable row level security;
alter table public.vw_voucher_events enable row level security;

revoke all on public.vw_households, public.vw_members, public.vw_invites, public.vw_vouchers, public.vw_voucher_events from anon;

drop policy if exists vw_households_select on public.vw_households;
create policy vw_households_select on public.vw_households for select to authenticated using (public.vw_is_member(id));
drop policy if exists vw_households_update on public.vw_households;
create policy vw_households_update on public.vw_households for update to authenticated using (public.vw_is_member(id)) with check (public.vw_is_member(id));

drop policy if exists vw_members_select on public.vw_members;
create policy vw_members_select on public.vw_members for select to authenticated using (public.vw_is_member(household_id));
drop policy if exists vw_members_update_self on public.vw_members;
create policy vw_members_update_self on public.vw_members for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists vw_invites_select on public.vw_invites;
create policy vw_invites_select on public.vw_invites for select to authenticated using (public.vw_is_member(household_id));

drop policy if exists vw_vouchers_all on public.vw_vouchers;
create policy vw_vouchers_all on public.vw_vouchers for all to authenticated
  using (public.vw_is_member(household_id)) with check (public.vw_is_member(household_id));

drop policy if exists vw_events_select on public.vw_voucher_events;
create policy vw_events_select on public.vw_voucher_events for select to authenticated using (public.vw_is_member(household_id));
drop policy if exists vw_events_insert on public.vw_voucher_events;
create policy vw_events_insert on public.vw_voucher_events for insert to authenticated
  with check (public.vw_is_member(household_id) and actor = auth.uid()
              and exists (select 1 from public.vw_vouchers v where v.id = voucher_id and v.household_id = vw_voucher_events.household_id));

-- ---------- RPCs ----------
create or replace function public.vw_create_household(p_id uuid, p_name text, p_display_name text,
  p_kdf_salt text, p_kdf_iterations int, p_key_check text) returns public.vw_households
language plpgsql security definer set search_path = public as $$
declare h vw_households;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  if exists (select 1 from vw_members where user_id = auth.uid()) then raise exception 'already in a household'; end if;
  insert into vw_households (id, name, kdf_salt, kdf_iterations, key_check, created_by)
    values (p_id, p_name, p_kdf_salt, p_kdf_iterations, p_key_check, auth.uid()) returning * into h;
  insert into vw_members (household_id, user_id, display_name) values (h.id, auth.uid(), p_display_name);
  return h;
end $$;

create or replace function public.vw_create_invite(p_household uuid) returns text
language plpgsql security definer set search_path = public as $$
declare c text;
begin
  if not vw_is_member(p_household) then raise exception 'not a member'; end if;
  c := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));
  insert into vw_invites (code, household_id, created_by) values (c, p_household, auth.uid());
  return c;
end $$;

create or replace function public.vw_join_household(p_code text, p_display_name text) returns public.vw_households
language plpgsql security definer set search_path = public as $$
declare inv vw_invites; h vw_households;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  if exists (select 1 from vw_members where user_id = auth.uid()) then raise exception 'already in a household'; end if;
  select * into inv from vw_invites where code = upper(trim(p_code)) for update;
  if inv.code is null or inv.used_by is not null or inv.expires_at < now() then raise exception 'invalid or expired invite'; end if;
  update vw_invites set used_by = auth.uid(), used_at = now() where code = inv.code;
  insert into vw_members (household_id, user_id, display_name) values (inv.household_id, auth.uid(), p_display_name);
  select * into h from vw_households where id = inv.household_id;
  return h;
end $$;

-- Atomic partial use: subtracts from the balance and logs who/when. Marks used at zero.
create or replace function public.vw_spend(p_voucher uuid, p_amount numeric) returns public.vw_vouchers
language plpgsql security definer set search_path = public as $$
declare v vw_vouchers;
begin
  select * into v from vw_vouchers where id = p_voucher for update;
  if v.id is null or not vw_is_member(v.household_id) then raise exception 'not found'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'amount must be positive'; end if;
  if p_amount > v.balance + 0.005 then raise exception 'amount exceeds balance'; end if;
  update vw_vouchers set balance = greatest(0, round(balance - p_amount, 2)),
    status = case when balance - p_amount <= 0.005 then 'used' else status end
    where id = p_voucher returning * into v;
  insert into vw_voucher_events (voucher_id, household_id, kind, amount, balance_after, actor)
    values (v.id, v.household_id, 'spent', round(p_amount, 2), v.balance, auth.uid());
  if v.status = 'used' then
    insert into vw_voucher_events (voucher_id, household_id, kind, amount, balance_after, actor)
      values (v.id, v.household_id, 'used_up', null, v.balance, auth.uid());
  end if;
  return v;
end $$;

-- Set an exact balance (e.g. after checking on the issuer's site). p_kind: balance_set | balance_checked.
create or replace function public.vw_set_balance(p_voucher uuid, p_balance numeric, p_kind text default 'balance_set') returns public.vw_vouchers
language plpgsql security definer set search_path = public as $$
declare v vw_vouchers;
begin
  if p_kind not in ('balance_set','balance_checked') then raise exception 'bad kind'; end if;
  select * into v from vw_vouchers where id = p_voucher for update;
  if v.id is null or not vw_is_member(v.household_id) then raise exception 'not found'; end if;
  if p_balance is null or p_balance < 0 then raise exception 'bad balance'; end if;
  update vw_vouchers set balance = round(p_balance, 2),
    status = case when p_balance <= 0.005 then 'used' else 'active' end
    where id = p_voucher returning * into v;
  insert into vw_voucher_events (voucher_id, household_id, kind, amount, balance_after, actor)
    values (v.id, v.household_id, p_kind, null, v.balance, auth.uid());
  return v;
end $$;

-- Fully used (-> archive) or restore from archive.
create or replace function public.vw_set_status(p_voucher uuid, p_status text) returns public.vw_vouchers
language plpgsql security definer set search_path = public as $$
declare v vw_vouchers;
begin
  if p_status not in ('active','used') then raise exception 'bad status'; end if;
  select * into v from vw_vouchers where id = p_voucher for update;
  if v.id is null or not vw_is_member(v.household_id) then raise exception 'not found'; end if;
  update vw_vouchers set status = p_status, balance = case when p_status = 'used' then 0 else balance end
    where id = p_voucher returning * into v;
  insert into vw_voucher_events (voucher_id, household_id, kind, amount, balance_after, actor)
    values (v.id, v.household_id, case when p_status = 'used' then 'used_up' else 'restored' end, null, v.balance, auth.uid());
  return v;
end $$;

revoke execute on function public.vw_create_household, public.vw_create_invite, public.vw_join_household,
  public.vw_spend, public.vw_set_balance, public.vw_set_status from anon, public;
grant execute on function public.vw_create_household, public.vw_create_invite, public.vw_join_household,
  public.vw_spend, public.vw_set_balance, public.vw_set_status, public.vw_is_member to authenticated;

-- ---------- Realtime (both phones see changes live) ----------
do $$ begin
  begin alter publication supabase_realtime add table public.vw_vouchers; exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.vw_voucher_events; exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.vw_members; exception when duplicate_object then null; end;
end $$;
