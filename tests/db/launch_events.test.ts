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

describe("launch_metrics", () => {
  type Metrics = {
    total_signups: number;
    signups_per_day: { day: string; count: number }[];
    first_duel_share: number | string | null;
    first_sprint_share: number | string | null;
    d1_retention: number | string | null;
    d7_retention: number | string | null;
    d30_retention: number | string | null;
  };

  const metrics = async (): Promise<Metrics> => {
    const m = (await db.query<{ m: Metrics | string }>(`select public.launch_metrics() as m`)).rows[0].m;
    return typeof m === "string" ? JSON.parse(m) : m;
  };

  // Event `daysAgo` UTC days before today, at UTC wall time `time`.
  const ev = (uid: string, name: string, daysAgo: number, time = "12:00:00") =>
    db.query(
      `insert into events (user_id, name, created_at)
       values ($1, $2, (((now() at time zone 'utc')::date - $3::int) + $4::time) at time zone 'utc')`,
      [uid, name, daysAgo, time],
    );

  const dayStr = async (daysAgo: number) =>
    (
      await db.query<{ d: string }>(`select to_char((now() at time zone 'utc')::date - $1::int, 'YYYY-MM-DD') as d`, [
        daysAgo,
      ])
    ).rows[0].d;

  const num = (v: number | string | null) => (v === null ? null : Number(v));

  test("seeded cohort gives exact numbers", async () => {
    const ids: string[] = [];
    for (const n of ["annie", "benny", "catty", "danny", "evely", "fayee", "gusty"]) ids.push(await makeUser(db, n));
    const [ann, ben, cat, dan, eve, fay, gus] = ids;

    // ann: 35 days old, visits D1, D7 and D30 exactly.
    await ev(ann, "signup", 35);
    await ev(ann, "visit", 34);
    await ev(ann, "visit", 28);
    await ev(ann, "visit", 5);
    await ev(ann, "first_duel", 35);

    // ben: 35 days old, signs up 23:59 UTC; visits D2 at 00:00:30 (not D1), D6, D8, D29, D31.
    await ev(ben, "signup", 35, "23:59:00");
    await ev(ben, "visit", 33, "00:00:30");
    await ev(ben, "visit", 29);
    await ev(ben, "visit", 27);
    await ev(ben, "visit", 6);
    await ev(ben, "visit", 4);
    await ev(ben, "first_sprint", 30);

    // cat: 10 days old (too young for D30), visits D1 at 23:59:59 and D7.
    await ev(cat, "signup", 10, "00:00:10");
    await ev(cat, "visit", 9, "23:59:59");
    await ev(cat, "visit", 3);
    await ev(cat, "first_duel", 9);
    await ev(cat, "first_sprint", 9);

    // dan: exactly 7 days old (eligible for D7), visits only on D6.
    await ev(dan, "signup", 7);
    await ev(dan, "visit", 1);

    // eve: 6 days old (not eligible for D7), visits on D6 = today.
    await ev(eve, "signup", 6);
    await ev(eve, "visit", 0);

    // fay: signed up today, not eligible for anything.
    await ev(fay, "signup", 0);

    // gus: events but no signup, ignored.
    await ev(gus, "first_duel", 20);
    await ev(gus, "first_sprint", 20);
    await ev(gus, "visit", 19);

    const m = await metrics();
    expect(Number(m.total_signups)).toBe(6);
    expect(m.signups_per_day.map((r) => ({ day: String(r.day), count: Number(r.count) }))).toEqual([
      { day: await dayStr(35), count: 2 },
      { day: await dayStr(10), count: 1 },
      { day: await dayStr(7), count: 1 },
      { day: await dayStr(6), count: 1 },
      { day: await dayStr(0), count: 1 },
    ]);
    // first_duel: ann, cat. first_sprint: ben, cat. gus ignored.
    expect(num(m.first_duel_share)).toBeCloseTo(2 / 6, 4);
    expect(num(m.first_sprint_share)).toBeCloseTo(2 / 6, 4);
    // D1: eligible ann, ben, cat, dan, eve; hits ann, cat.
    expect(num(m.d1_retention)).toBeCloseTo(2 / 5, 4);
    // D7: eligible ann, ben, cat, dan; hits ann, cat.
    expect(num(m.d7_retention)).toBeCloseTo(2 / 4, 4);
    // D30: eligible ann, ben; hits ann.
    expect(num(m.d30_retention)).toBeCloseTo(1 / 2, 4);
  });

  test("empty table: zero signups, null shares and retention", async () => {
    const m = await metrics();
    expect(Number(m.total_signups)).toBe(0);
    expect(m.signups_per_day).toEqual([]);
    expect(m.first_duel_share).toBeNull();
    expect(m.first_sprint_share).toBeNull();
    expect(m.d1_retention).toBeNull();
    expect(m.d7_retention).toBeNull();
    expect(m.d30_retention).toBeNull();
  });

  test("anon and authenticated get permission denied", async () => {
    const a = await makeUser(db, "alice");
    for (const uid of [null, a]) {
      const err = await errorOf(asUser(db, uid, `select public.launch_metrics()`));
      expect(err?.message).toMatch(/permission denied/i);
    }
  });
});
