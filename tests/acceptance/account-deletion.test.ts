import { createHash, randomUUID } from "node:crypto";
import { beforeEach, describe, expect, test } from "vitest";
import { asUser, createDb, makeUser, rpc, seedQuestions, type Db } from "../db/harness";

// Account deletion: delete_account_data(uid) (server only), FKs that keep opponents' history,
// banned email hashes that block signing up again.

const ALICE_EMAIL = "alice@example.com";
const BOB_EMAIL = "bob@example.com";

let db: Db;
let alice: string;
let bob: string;

beforeEach(async () => {
  db = await createDb();
  // The harness's auth.users has only an id; real Supabase also has email.
  await db.exec(`alter table auth.users add column if not exists email text`);
  await seedQuestions(db, 1);
  await seedQuestions(db, 1, "practice");
  alice = await makeUser(db, "alice");
  bob = await makeUser(db, "bob");
  await db.query(`update auth.users set email = $2 where id = $1`, [alice, ALICE_EMAIL]);
  await db.query(`update auth.users set email = $2 where id = $1`, [bob, BOB_EMAIL]);
}, 180_000);

async function errorOf(p: Promise<unknown>): Promise<Error | null> {
  try {
    await p;
    return null;
  } catch (e) {
    return e as Error;
  }
}

/** As the server does it: service_role. */
const deleteAccount = (uid: string) =>
  db.transaction(async (tx) => {
    await tx.exec(`set local role service_role`);
    await tx.query(`select public.delete_account_data($1::uuid)`, [uid]);
  });

const count = async (sql: string, params: unknown[] = []) =>
  (await db.query<{ n: number }>(`select count(*)::int as n from (${sql}) x`, params)).rows[0].n;

const banPermanent = (uid: string) =>
  db.query(`insert into bans (user_id, starts_at, ends_at, flag_count) values ($1, now() - interval '1 minute', null, 9)`, [uid]);

async function finishedMatch(a: string, b: string) {
  const m = await db.query<{ id: string }>(
    `insert into matches (mode, status, started_at, ends_at, finished_at)
     values ('ranked', 'finished', now() - interval '10 minutes', now() - interval '5 minutes', now() - interval '5 minutes') returning id`,
  );
  const id = m.rows[0].id;
  await db.query(
    `insert into match_players (match_id, user_id, elo_before, elo_after, score, result) values
       ($1, $2, 900, 916, 3, 'win'), ($1, $3, 900, 884, 1, 'loss')`,
    [id, a, b],
  );
  return id;
}

const signUp = (email: string | null) => db.query(`insert into auth.users (id, email) values ($1, $2)`, [randomUUID(), email]);

describe("schema", () => {
  test("match_players.user_id is nullable and every user FK sets null on delete", async () => {
    const col = await db.query<{ is_nullable: string }>(
      `select is_nullable from information_schema.columns
        where table_schema = 'public' and table_name = 'match_players' and column_name = 'user_id'`,
    );
    expect(col.rows[0].is_nullable).toBe("YES");

    const fks = await db.query<{ tbl: string; col: string; del: string }>(
      `select c.conrelid::regclass::text as tbl, a.attname::text as col, c.confdeltype::text as del
         from pg_constraint c
         join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
        where c.contype = 'f' and c.confrelid = 'public.profiles'::regclass
          and (c.conrelid::regclass::text, a.attname::text) in
              (('match_players', 'user_id'), ('matches', 'ghost_user_id'), ('matches', 'forfeited_by'),
               ('reports', 'reported_user_id'), ('algo_matches', 'winner'))
        order by 1, 2`,
    );
    expect(fks.rows).toEqual([
      { tbl: "algo_matches", col: "winner", del: "n" },
      { tbl: "match_players", col: "user_id", del: "n" },
      { tbl: "matches", col: "forfeited_by", del: "n" },
      { tbl: "matches", col: "ghost_user_id", del: "n" },
      { tbl: "reports", col: "reported_user_id", del: "n" },
    ]);
  });

  test("upserts on (match_id, user_id) still work", async () => {
    const m = await finishedMatch(alice, bob);
    const err = await errorOf(
      db.query(
        `insert into match_players (match_id, user_id, elo_before) values ($1, $2, 900)
         on conflict (match_id, user_id) do update set elo_before = excluded.elo_before`,
        [m, bob],
      ),
    );
    expect(err).toBeNull();
    expect(await count(`select 1 from match_players where match_id = $1`, [m])).toBe(2);
  });
});

describe("delete_account_data", () => {
  test("only the server can call it", async () => {
    expect(await errorOf(asUser(db, alice, `select public.delete_account_data($1::uuid)`, [alice]))).not.toBeNull();
    expect(await errorOf(asUser(db, null, `select public.delete_account_data($1::uuid)`, [alice]))).not.toBeNull();
    expect(await count(`select 1 from profiles where id = $1`, [alice])).toBe(1);
  });

  test("a normal delete removes the player's data and waitlist row, and nobody else's", async () => {
    await db.query(`insert into waitlist (email) values ($1), ($2)`, [ALICE_EMAIL, BOB_EMAIL]);
    await rpc(db, alice, "log_event", ["visit"]);
    await rpc(db, alice, "next_practice_question", [1, null, null]);
    await db.query(`insert into queue (user_id, elo) values ($1, 900)`, [alice]);
    await db.query(
      `insert into sprint_runs (user_id, seed, settings, preset, duration_sec) values ($1, 's', '{}'::jsonb, 'custom', 120)`,
      [alice],
    );

    expect(await errorOf(deleteAccount(alice))).toBeNull();

    expect(await count(`select 1 from profiles where id = $1`, [alice])).toBe(0);
    expect(await count(`select 1 from events where user_id = $1`, [alice])).toBe(0);
    expect(await count(`select 1 from practice_state where user_id = $1`, [alice])).toBe(0);
    expect(await count(`select 1 from queue where user_id = $1`, [alice])).toBe(0);
    expect(await count(`select 1 from sprint_runs where user_id = $1`, [alice])).toBe(0);
    expect(await count(`select 1 from waitlist where email = $1`, [ALICE_EMAIL])).toBe(0);
    expect(await count(`select 1 from waitlist where email = $1`, [BOB_EMAIL])).toBe(1);
    expect(await count(`select 1 from profiles where id = $1`, [bob])).toBe(1);
  });

  test("the opponent keeps their history, with a null user in place of the deleted one", async () => {
    const m1 = await finishedMatch(alice, bob);
    await db.query(`update matches set forfeited_by = $2 where id = $1`, [m1, alice]);
    const m2 = (
      await db.query<{ id: string }>(
        `insert into matches (mode, status, ghost_user_id, finished_at) values ('async', 'finished', $1, now()) returning id`,
        [alice],
      )
    ).rows[0].id;
    await db.query(
      `insert into match_players (match_id, user_id, elo_before, is_ghost) values ($1, $2, 900, false), ($1, $3, 900, true)`,
      [m2, bob, alice],
    );
    await db.query(
      `insert into reports (reporter_id, match_id, kind, reported_user_id, reason) values ($1, $2, 'player', $3, 'rude')`,
      [bob, m1, alice],
    );

    expect(await errorOf(deleteAccount(alice))).toBeNull();

    const players = await db.query<{ user_id: string | null; result: string }>(
      `select user_id, result from match_players where match_id = $1 order by result`,
      [m1],
    );
    expect(players.rows).toEqual([
      { user_id: bob, result: "loss" },
      { user_id: null, result: "win" },
    ]);
    const m = await db.query(`select forfeited_by from matches where id = $1`, [m1]);
    expect(m.rows[0]).toEqual({ forfeited_by: null });
    const g = await db.query(`select ghost_user_id from matches where id = $1`, [m2]);
    expect(g.rows[0]).toEqual({ ghost_user_id: null });
    const r = await db.query(`select reported_user_id from reports where reporter_id = $1`, [bob]);
    expect(r.rows).toEqual([{ reported_user_id: null }]);

    const recent = await asUser<{ match_id: string; result: string; opponent: string | null }>(
      db,
      null,
      `select * from public.get_recent_matches('bob')`,
    );
    expect(recent.find((x) => x.match_id === m1)).toMatchObject({ result: "loss", opponent: null });
  });

  test("both players of a match can delete their accounts", async () => {
    const m = await finishedMatch(alice, bob);
    expect(await errorOf(deleteAccount(alice))).toBeNull();
    expect(await errorOf(deleteAccount(bob))).toBeNull();
    expect(await count(`select 1 from match_players where match_id = $1 and user_id is null`, [m])).toBe(2);
  });

  test("a live duel blocks deletion; finished matches and being replayed as a ghost don't", async () => {
    const live = (
      await db.query<{ id: string }>(`insert into matches (mode, status, started_at) values ('ranked', 'active', now()) returning id`)
    ).rows[0].id;
    await db.query(`insert into match_players (match_id, user_id, elo_before) values ($1, $2, 900), ($1, $3, 900)`, [live, alice, bob]);

    const err = await errorOf(deleteAccount(alice));
    expect(err?.message ?? "not refused").toMatch(/live_duel/);
    expect(await count(`select 1 from profiles where id = $1`, [alice])).toBe(1);
    expect(await count(`select 1 from match_players where match_id = $1 and user_id = $2`, [live, alice])).toBe(1);

    // Carol is playing an async replay of Dave's run: Dave can still delete.
    const carol = await makeUser(db, "carol");
    const dave = await makeUser(db, "dave");
    const replay = (
      await db.query<{ id: string }>(
        `insert into matches (mode, status, started_at, ghost_user_id) values ('async', 'active', now(), $1) returning id`,
        [dave],
      )
    ).rows[0].id;
    await db.query(
      `insert into match_players (match_id, user_id, elo_before, is_ghost) values ($1, $2, 900, false), ($1, $3, 900, true)`,
      [replay, carol, dave],
    );
    expect(await errorOf(deleteAccount(dave))).toBeNull();
    expect(await count(`select 1 from profiles where id = $1`, [dave])).toBe(0);

    await db.query(`update matches set status = 'void' where id = $1`, [live]);
    expect(await errorOf(deleteAccount(alice))).toBeNull();
  });

  test("a banned player's email hash is recorded, and it blocks signing up again", async () => {
    await banPermanent(alice);
    expect(await errorOf(deleteAccount(alice))).toBeNull();

    const rows = await db.query<{ r: string }>(`select row_to_json(h)::text as r from private.banned_email_hashes h`);
    expect(rows.rows).toHaveLength(1);
    const plainSha = createHash("sha256").update(ALICE_EMAIL).digest("hex");
    expect(rows.rows[0].r).not.toContain(ALICE_EMAIL);
    expect(rows.rows[0].r).not.toContain(plainSha);

    // The server then removes the auth user.
    await db.query(`delete from auth.users where id = $1`, [alice]);

    const err = await errorOf(signUp("ALICE@Example.com"));
    expect(err?.message ?? "not refused").toMatch(/email_banned/);
    expect(await errorOf(signUp("carol@example.com"))).toBeNull();
    expect(await errorOf(signUp(null))).toBeNull();
  });

  test("an unbanned player leaves no hash and can sign up again", async () => {
    expect(await errorOf(deleteAccount(bob))).toBeNull();
    expect(await count(`select 1 from private.banned_email_hashes`)).toBe(0);
    await db.query(`delete from auth.users where id = $1`, [bob]);
    expect(await errorOf(signUp(BOB_EMAIL))).toBeNull();
  });

  test("retries converge: twice, unknown uid, after a partial delete, after the auth user is gone", async () => {
    await banPermanent(alice);
    expect(await errorOf(deleteAccount(alice))).toBeNull();
    expect(await errorOf(deleteAccount(alice))).toBeNull();
    expect(await count(`select 1 from private.banned_email_hashes`)).toBe(1);

    expect(await errorOf(deleteAccount(randomUUID()))).toBeNull();

    // Partial: the profile went, the waitlist row didn't.
    await db.query(`insert into waitlist (email) values ($1)`, [BOB_EMAIL]);
    await db.query(`delete from profiles where id = $1`, [bob]);
    expect(await errorOf(deleteAccount(bob))).toBeNull();
    expect(await count(`select 1 from waitlist where email = $1`, [BOB_EMAIL])).toBe(0);

    await db.query(`delete from auth.users where id = $1`, [alice]);
    expect(await errorOf(deleteAccount(alice))).toBeNull();
    expect(await count(`select 1 from private.banned_email_hashes`)).toBe(1);
  });
});

describe("harness without an email column", () => {
  test("signing up still works when auth.users has no email column", async () => {
    const bare = await createDb();
    expect(await errorOf(makeUser(bare, "zed"))).toBeNull();
  }, 180_000);
});
