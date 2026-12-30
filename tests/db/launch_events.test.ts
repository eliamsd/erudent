import { beforeEach, describe, expect, test } from "vitest";
import { asUser, createDb, makeUser, rpc, type Db } from "./harness";

// Launch events: public.log_event records signup/first_duel/first_sprint once per user,
// visit once per user per UTC day, only for the caller. Players can't read the table.

let db: Db;

beforeEach(async () => {
  db = await createDb();
}, 180_000);

async function errorOf(p: Promise<unknown>): Promise<Error | null> {
  try {
    await p;
    return null;
  } catch (e) {
    return e as Error;
  }
}

const rowsOf = async (uid: string, name?: string) =>
  (
    await db.query<{ n: number }>(
      `select count(*)::int as n from events where user_id = $1 and ($2::text is null or name = $2)`,
      [uid, name ?? null],
    )
  ).rows[0].n;

describe("launch_events", () => {
  test("one-time events dedupe", async () => {
    const a = await makeUser(db, "alice");
    for (const name of ["signup", "first_duel", "first_sprint"]) {
      await rpc(db, a, "log_event", [name]);
      await rpc(db, a, "log_event", [name]);
      expect(await rowsOf(a, name)).toBe(1);
    }
  });

  test("visit dedupes per UTC day", async () => {
    const a = await makeUser(db, "alice");
    await rpc(db, a, "log_event", ["visit"]);
    await rpc(db, a, "log_event", ["visit"]);
    expect(await rowsOf(a, "visit")).toBe(1);

    await db.query(`update events set created_at = now() - interval '1 day'`);
    await rpc(db, a, "log_event", ["visit"]);
    expect(await rowsOf(a, "visit")).toBe(2);
  });

  test("a user can't log for someone else", async () => {
    const a = await makeUser(db, "alice");
    const b = await makeUser(db, "bobby");
    await rpc(db, a, "log_event", ["signup"]);
    await rpc(db, a, "log_event", ["visit"]);
    const owners = await db.query<{ user_id: string }>(`select distinct user_id from events`);
    expect(owners.rows).toEqual([{ user_id: a }]);
    expect(await rowsOf(b)).toBe(0);
  });

  test("anon can't call log_event", async () => {
    const err = await errorOf(asUser(db, null, `select public.log_event('visit')`));
    expect(err?.message).toMatch(/permission denied/i);
  });

  test("unknown names are rejected", async () => {
    const a = await makeUser(db, "alice");
    const err = await errorOf(rpc(db, a, "log_event", ["purchase"]));
    expect(err?.message).toBe("unknown_event");
    expect(await rowsOf(a)).toBe(0);
  });

  test("players can't read the table", async () => {
    const a = await makeUser(db, "alice");
    await rpc(db, a, "log_event", ["signup"]);
    let rows: unknown[] = [];
    const err = await errorOf(
      asUser(db, a, `select * from events`).then((r) => {
        rows = r;
      }),
    );
    if (err) expect(err.message).toMatch(/permission denied/i);
    else expect(rows).toEqual([]);
  });
});

describe("server-side first events", () => {
  async function finishMatch(players: string[]) {
    const m = await db.query<{ id: string }>(`insert into matches (mode, status) values ('ranked', 'active') returning id`);
    const id = m.rows[0].id;
    for (const p of players) {
      await db.query(`insert into match_players (match_id, user_id, elo_before, is_ghost) values ($1, $2, 900, false)`, [
        id,
        p,
      ]);
    }
    await db.query(`update matches set status = 'finished', finished_at = now() where id = $1`, [id]);
  }

  async function verifyRun(uid: string) {
    const r = await db.query<{ id: string }>(
      `insert into sprint_runs (user_id, seed, settings, preset, duration_sec) values ($1, 's', '{}', 'zetamac', 120) returning id`,
      [uid],
    );
    await db.query(`update sprint_runs set status = 'verified' where id = $1`, [r.rows[0].id]);
  }

  test("finishing ranked matches logs first_duel once per player", async () => {
    const a = await makeUser(db, "alice");
    const b = await makeUser(db, "bobby");
    await finishMatch([a, b]);
    expect(await rowsOf(a, "first_duel")).toBe(1);
    expect(await rowsOf(b, "first_duel")).toBe(1);
    await finishMatch([a, b]);
    expect(await rowsOf(a, "first_duel")).toBe(1);
    expect(await rowsOf(b, "first_duel")).toBe(1);
  });

  test("verifying Sprint runs logs first_sprint once", async () => {
    const a = await makeUser(db, "alice");
    await verifyRun(a);
    expect(await rowsOf(a, "first_sprint")).toBe(1);
    await verifyRun(a);
    expect(await rowsOf(a, "first_sprint")).toBe(1);
  });
});
