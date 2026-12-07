// Runs the real migration in an in-process Postgres (PGlite) with a minimal Supabase stub,
// then checks RLS isolation between households and the spend/balance RPCs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const MIGRATION = readFileSync(new URL('../supabase/migrations/001_vw_schema.sql', import.meta.url), 'utf8');
const MIGRATION2 = readFileSync(new URL('../supabase/migrations/002_auth_user_fk_on_delete.sql', import.meta.url), 'utf8');
const U = { gil: '00000000-0000-0000-0000-00000000000a', wife: '00000000-0000-0000-0000-00000000000b', stranger: '00000000-0000-0000-0000-00000000000c' };
const H = '11111111-1111-1111-1111-111111111111';
const H2 = '22222222-2222-2222-2222-222222222222';
const V1 = '33333333-3333-3333-3333-333333333333';

async function setup() {
  const db = new PGlite();
  await db.exec(`
    create schema auth;
    create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create role anon nologin; create role authenticated nologin;
    grant usage on schema public, auth to anon, authenticated;
    grant execute on function auth.uid() to anon, authenticated;
    create publication supabase_realtime;
    alter default privileges in schema public grant select, insert, update, delete on tables to anon, authenticated;
    alter default privileges in schema public grant execute on functions to anon, authenticated;
    insert into auth.users values ('${U.gil}'), ('${U.wife}'), ('${U.stranger}');
  `);
  await db.exec(MIGRATION);
  await db.exec(MIGRATION); // idempotent re-run
  await db.exec(MIGRATION2);
  await db.exec(MIGRATION2);
  return db;
}

// Run `fn` as a signed-in user (role authenticated + JWT sub), like PostgREST does.
async function as(db, uid, sql, params = []) {
  return db.transaction(async (tx) => {
    await tx.exec(`set local role authenticated; select set_config('request.jwt.claim.sub', '${uid}', true);`);
    return (await tx.query(sql, params)).rows;
  });
}

test('households, invites, RLS isolation and atomic spend', async () => {
  const db = await setup();
  await as(db, U.gil, `select vw_create_household($1, 'משפחת וינר', 'גיל', 'salt', 600000, 'v1.a.b')`, [H]);
  await as(db, U.stranger, `select vw_create_household($1, 'Other', 'X', 'salt', 600000, 'v1.a.b')`, [H2]);
  await assert.rejects(as(db, U.gil, `select vw_create_household($1, 'dup', 'גיל', 's', 600000, 'v1.a.b')`, [H2]), /already in a household/);

  const [{ vw_create_invite: code }] = await as(db, U.gil, 'select vw_create_invite($1)', [H]);
  assert.match(code, /^[0-9A-F]{8}$/);
  await assert.rejects(as(db, U.stranger, 'select vw_create_invite($1)', [H]), /not a member/);
  await as(db, U.wife, `select vw_join_household($1, 'אשתי')`, [code.toLowerCase()]);
  await assert.rejects(as(db, U.stranger, `select vw_join_household($1, 'x')`, [code]), /invalid or expired invite|already/);

  await as(db, U.gil, `insert into vw_vouchers (id, household_id, issuer, label, secret_ct, original_amount, balance, expiry)
                       values ($1, $2, 'htz', 'הייטקזון', 'v1.iv.ct', 200, 200, '2027-01-31')`, [V1, H]);
  assert.equal((await as(db, U.wife, 'select * from vw_vouchers')).length, 1, 'wife sees the voucher');
  assert.equal((await as(db, U.stranger, 'select * from vw_vouchers')).length, 0, 'stranger sees nothing');
  assert.equal((await as(db, U.stranger, 'select * from vw_voucher_events')).length, 0);
  assert.equal((await as(db, U.stranger, 'select * from vw_households where id = $1', [H])).length, 0);
  await assert.rejects(as(db, U.stranger, `insert into vw_vouchers (id, household_id, issuer, label, secret_ct, balance) values (gen_random_uuid(), $1, 'buyme', 'x', 'v1.a.b', 1)`, [H]));
  await assert.rejects(as(db, U.stranger, 'select vw_spend($1, 10)', [V1]), /not found/);
  const upd = await as(db, U.stranger, `update vw_vouchers set balance = 0 where id = $1 returning id`, [V1]);
  assert.equal(upd.length, 0, 'stranger cannot update');
  await assert.rejects(as(db, U.gil, `insert into vw_vouchers (id, household_id, issuer, label, secret_ct, balance) values (gen_random_uuid(), $1, 'buyme', 'x', 'PLAINTEXT', 1)`, [H]), /check/i);

  const [s1] = await as(db, U.wife, 'select * from vw_spend($1, 50.25)', [V1]);
  assert.equal(Number(s1.balance), 149.75); assert.equal(s1.status, 'active');
  await assert.rejects(as(db, U.gil, 'select vw_spend($1, 200)', [V1]), /exceeds/);
  await assert.rejects(as(db, U.gil, 'select vw_spend($1, 0)', [V1]), /positive/);
  const [s2] = await as(db, U.gil, 'select * from vw_spend($1, 149.75)', [V1]);
  assert.equal(Number(s2.balance), 0); assert.equal(s2.status, 'used');
  const [r] = await as(db, U.gil, `select * from vw_set_balance($1, 30, 'balance_checked')`, [V1]);
  assert.equal(r.status, 'active'); assert.equal(Number(r.balance), 30);
  const [u] = await as(db, U.gil, `select * from vw_set_status($1, 'used')`, [V1]);
  assert.equal(u.status, 'used'); assert.equal(Number(u.balance), 0);

  const ev = await as(db, U.wife, 'select kind, amount, actor from vw_voucher_events where voucher_id = $1 order by created_at, kind', [V1]);
  const kinds = ev.map((e) => e.kind).sort();
  assert.deepEqual(kinds, ['balance_checked', 'created', 'spent', 'spent', 'used_up', 'used_up'].sort());
  assert.ok(ev.some((e) => e.kind === 'spent' && e.actor === U.wife && Number(e.amount) === 50.25), 'event records who spent');

  await assert.rejects(as(db, U.wife, `insert into vw_voucher_events (voucher_id, household_id, kind, actor) values ($1, $2, 'edited', $3)`, [V1, H, U.gil]), 'cannot forge another actor');
  await as(db, U.wife, `insert into vw_voucher_events (voucher_id, household_id, kind, actor) values ($1, $2, 'edited', $3)`, [V1, H, U.wife]);

  await db.exec('reset role');
  const anon = await db.transaction(async (tx) => { await tx.exec('set local role anon'); return tx.query('select * from vw_vouchers').catch((e) => e); });
  assert.ok(anon instanceof Error, 'anon has no table access');
  const anonRpc = await db.transaction(async (tx) => { await tx.exec('set local role anon'); return tx.query(`select vw_create_invite('${H}')`).catch((e) => e); });
  assert.ok(anonRpc instanceof Error && /permission denied/.test(anonRpc.message), 'anon cannot call RPCs');
  await db.close();
});

test('deleting an auth user succeeds: members cascade, audit FKs become null, data remains', async () => {
  const db = await setup();
  await as(db, U.gil, `select vw_create_household($1, 'משפחת וינר', 'גיל', 'salt', 600000, 'v1.a.b')`, [H]);
  const [{ vw_create_invite: code }] = await as(db, U.gil, 'select vw_create_invite($1)', [H]);
  await as(db, U.wife, `select vw_join_household($1, 'אשתי')`, [code]);
  await as(db, U.gil, `insert into vw_vouchers (id, household_id, issuer, label, secret_ct, original_amount, balance)
                       values ($1, $2, 'buyme', 'בדיקה', 'v1.iv.ct', 100, 100)`, [V1, H]);
  await as(db, U.wife, 'select * from vw_spend($1, 20)', [V1]);

  await db.exec('reset role');
  await db.query(`delete from auth.users where id = $1`, [U.wife]);

  const members = await db.query('select user_id from vw_members where household_id = $1', [H]);
  assert.deepEqual(members.rows.map((r) => r.user_id), [U.gil], 'wife membership is removed');
  const leftoverActor = await db.query('select id from vw_voucher_events where actor = $1', [U.wife]);
  assert.equal(leftoverActor.rows.length, 0, 'wife no longer referenced as actor');
  const events = await db.query('select kind, actor from vw_voucher_events where voucher_id = $1', [V1]);
  assert.ok(events.rows.some((e) => e.kind === 'spent' && e.actor === null), 'spend history kept with null actor');
  const vouchers = await db.query('select id from vw_vouchers where household_id = $1', [H]);
  assert.equal(vouchers.rows.length, 1, 'voucher survives');
  const invites = await db.query('select created_by, used_by from vw_invites where household_id = $1', [H]);
  assert.equal(invites.rows[0].created_by, U.gil);
  assert.equal(invites.rows[0].used_by, null, 'used_by is cleared');

  await db.query(`delete from auth.users where id = $1`, [U.gil]);
  const h = await db.query('select id, created_by from vw_households where id = $1', [H]);
  assert.equal(h.rows.length, 1);
  assert.equal(h.rows[0].created_by, null, 'household remains after creator is deleted');
  const mem = await db.query('select * from vw_members where household_id = $1', [H]);
  assert.equal(mem.rows.length, 0);
  const v = await db.query('select created_by, updated_by from vw_vouchers where id = $1', [V1]);
  assert.equal(v.rows[0].created_by, null);
  await db.close();
});
