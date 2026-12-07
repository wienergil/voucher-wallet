-- Allow deleting a user in the Supabase dashboard (otherwise: "Database error deleting user").
-- Audit columns (who created / used / updated / acted) become NULL; membership already
-- cascades via vw_members.user_id. Safe to re-run. Fresh installs get the same FKs from 001.

alter table public.vw_households alter column created_by drop not null;
alter table public.vw_households drop constraint if exists vw_households_created_by_fkey;
alter table public.vw_households
  add constraint vw_households_created_by_fkey
  foreign key (created_by) references auth.users(id) on delete set null;

alter table public.vw_invites alter column created_by drop not null;
alter table public.vw_invites drop constraint if exists vw_invites_created_by_fkey;
alter table public.vw_invites
  add constraint vw_invites_created_by_fkey
  foreign key (created_by) references auth.users(id) on delete set null;

alter table public.vw_invites drop constraint if exists vw_invites_used_by_fkey;
alter table public.vw_invites
  add constraint vw_invites_used_by_fkey
  foreign key (used_by) references auth.users(id) on delete set null;

alter table public.vw_vouchers alter column created_by drop not null;
alter table public.vw_vouchers drop constraint if exists vw_vouchers_created_by_fkey;
alter table public.vw_vouchers
  add constraint vw_vouchers_created_by_fkey
  foreign key (created_by) references auth.users(id) on delete set null;

alter table public.vw_vouchers drop constraint if exists vw_vouchers_updated_by_fkey;
alter table public.vw_vouchers
  add constraint vw_vouchers_updated_by_fkey
  foreign key (updated_by) references auth.users(id) on delete set null;

alter table public.vw_voucher_events alter column actor drop not null;
alter table public.vw_voucher_events drop constraint if exists vw_voucher_events_actor_fkey;
alter table public.vw_voucher_events
  add constraint vw_voucher_events_actor_fkey
  foreign key (actor) references auth.users(id) on delete set null;
