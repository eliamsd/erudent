import { createHmac, randomUUID } from "node:crypto";
import { beforeEach, describe, expect, test } from "vitest";
import { createDb, makeUser, seedQuestions, type Db } from "./harness";

// Account deletion (20261230160000_account_deletion.sql): delete_account_data(uid) for the server,
// opponents' history kept with a null user, live duels refused, banned email hashes that block
// signing up again, and retries that converge.

let db: Db;
let alice: string;
let bob: string;

beforeEach(async () => {
  db = await createDb();
  await db.exec(`alter table auth.users add column if not exists email text`);
  await seedQuestions(db, 1);
  alice = await makeUser(db, "alice");
  bob = await makeUser(db, "bob");
  await db.query(`update auth.users set email = $2 where id = $1`, [alice, "alice@example.com"]);
  await db.query(`update auth.users set email = $2 where id = $1`, [bob, "bob@example.com"]);
}, 180_000);

async function errorOf(p: Promise<unknown>): Promise<Error | null> {
  try {
    await p;
    return null;
  } catch (e) {
    return e as Error;
  }
}

const deleteAccount = (uid: string) =>
  db.transaction(async (tx) => {
    await tx.exec(`set local role service_role`);
    await tx.query(`select public.delete_account_data($1::uuid)`, [uid]);
  });

const count = async (sql: string, params: unknown[] = []) =>
  (await db.query<{ n: number }>(`select count(*)::int as n from (${sql}) x`, params)).rows[0].n;

async function match(status: string, a: string, b: string) {
  const id = (
    await db.query<{ id: string }>(
      `insert into matches (mode, status, started_at, finished_at)
       values ('ranked', $1, now() - interval '10 minutes', case when $1 = 'active' then null else now() end) returning id`,
      [status],
    )
  ).rows[0].id;
  await db.query(
    `insert into match_players (match_id, user_id, elo_before, result) values ($1, $2, 900, 'win'), ($1, $3, 900, 'loss')`,
    [id, a, b],
  );
  return id;
}

test("hmac_sha256 matches RFC 4231 and node's HMAC", async () => {
  const r = await db.query<{ h: string }>(
    `select encode(private.hmac_sha256(convert_to('Jefe', 'UTF8'), convert_to('what do ya want for nothing?', 'UTF8')), 'hex') as h`,
  );
  expect(r.rows[0].h).toBe("5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");
  const longKey = "k".repeat(100);
  const r2 = await db.query<{ h: string }>(
    `select encode(private.hmac_sha256(convert_to($1, 'UTF8'), convert_to('msg', 'UTF8')), 'hex') as h`,
    [longKey],
  );
  expect(r2.rows[0].h).toBe(createHmac("sha256", longKey).update("msg").digest("hex"));
});

test("a normal delete removes the profile and the player's rows", async () => {
  await db.query(`insert into waitlist (email) values ('alice@example.com')`);
  await db.query(`insert into queue (user_id, elo) values ($1, 900)`, [alice]);
  expect(await errorOf(deleteAccount(alice))).toBeNull();
  expect(await count(`select 1 from profiles where id = $1`, [alice])).toBe(0);
  expect(await count(`select 1 from queue where user_id = $1`, [alice])).toBe(0);
  expect(await count(`select 1 from waitlist`)).toBe(0);
  expect(await count(`select 1 from profiles where id = $1`, [bob])).toBe(1);
});

test("the opponent's history stays, with a null user", async () => {
  const m = await match("finished", alice, bob);
  await db.query(`update matches set forfeited_by = $2 where id = $1`, [m, alice]);
  expect(await errorOf(deleteAccount(alice))).toBeNull();
  const rows = await db.query(`select user_id, result from match_players where match_id = $1 order by result`, [m]);
  expect(rows.rows).toEqual([
    { user_id: bob, result: "loss" },
    { user_id: null, result: "win" },
  ]);
  expect((await db.query(`select forfeited_by from matches where id = $1`, [m])).rows).toEqual([{ forfeited_by: null }]);
});

describe("live duels", () => {
  test("an active match as a live player refuses", async () => {
    await match("active", alice, bob);
    expect((await errorOf(deleteAccount(alice)))?.message).toMatch(/live_duel/);
    expect(await count(`select 1 from profiles where id = $1`, [alice])).toBe(1);
  });

  test("being replayed as a ghost doesn't block, and finished or void matches don't either", async () => {
    const replay = (
      await db.query<{ id: string }>(
        `insert into matches (mode, status, started_at, ghost_user_id) values ('async', 'active', now(), $1) returning id`,
        [alice],
      )
    ).rows[0].id;
    await db.query(
      `insert into match_players (match_id, user_id, elo_before, is_ghost) values ($1, $2, 900, false), ($1, $3, 900, true)`,
      [replay, bob, alice],
    );
    await match("finished", alice, bob);
    await match("void", alice, bob);
    expect(await errorOf(deleteAccount(alice))).toBeNull();
    expect(await count(`select 1 from profiles where id = $1`, [alice])).toBe(0);
  });
});

describe("banned emails", () => {
  test("a banned player's hash is recorded and blocks re-signup, case-insensitively", async () => {
    await db.query(`insert into bans (user_id, starts_at, ends_at, flag_count) values ($1, now() - interval '1 minute', null, 9)`, [
      alice,
    ]);
    expect(await errorOf(deleteAccount(alice))).toBeNull();
    expect(await count(`select 1 from private.banned_email_hashes`)).toBe(1);
    await db.query(`delete from auth.users where id = $1`, [alice]);

    const signUp = (email: string | null) => db.query(`insert into auth.users (id, email) values ($1, $2)`, [randomUUID(), email]);
    expect((await errorOf(signUp("  Alice@EXAMPLE.com ")))?.message).toMatch(/email_banned/);
    expect(await errorOf(signUp("someone@example.com"))).toBeNull();
    expect(await errorOf(signUp(null))).toBeNull();
  });

  test("an unbanned player leaves no hash", async () => {
    expect(await errorOf(deleteAccount(bob))).toBeNull();
    expect(await count(`select 1 from private.banned_email_hashes`)).toBe(0);
  });
});

test("retries after a partial delete converge", async () => {
  await db.query(`insert into waitlist (email) values ('bob@example.com')`);
  await db.query(`delete from profiles where id = $1`, [bob]);
  expect(await errorOf(deleteAccount(bob))).toBeNull();
  expect(await errorOf(deleteAccount(bob))).toBeNull();
  expect(await count(`select 1 from waitlist`)).toBe(0);
  await db.query(`delete from auth.users where id = $1`, [bob]);
  expect(await errorOf(deleteAccount(bob))).toBeNull();
  expect(await errorOf(deleteAccount(randomUUID()))).toBeNull();
});
