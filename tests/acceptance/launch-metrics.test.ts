import { beforeEach, describe, expect, test } from "vitest";
import { asUser, createDb, makeUser, type Db } from "../db/harness";

// Ticket 605: public.launch_metrics() — service-only jsonb launch metrics over public.events.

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

const exists = async () =>
  (await db.query<{ p: string | null }>(`select to_regprocedure('public.launch_metrics()')::text as p`)).rows[0].p !==
  null;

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
  const res = await db.query<{ m: Metrics | string }>(`select public.launch_metrics() as m`);
  const m = res.rows[0].m;
  return typeof m === "string" ? JSON.parse(m) : m;
};

/** Insert an event `daysAgo` UTC days before today, at UTC wall time `time`. */
async function ev(uid: string, name: string, daysAgo: number, time = "12:00:00") {
  await db.query(
    `insert into public.events (user_id, name, created_at)
     values ($1, $2, (((now() at time zone 'utc')::date - $3::int) + $4::time) at time zone 'utc')`,
    [uid, name, daysAgo, time],
  );
}

const dayStr = async (daysAgo: number) =>
  (
    await db.query<{ d: string }>(`select to_char((now() at time zone 'utc')::date - $1::int, 'YYYY-MM-DD') as d`, [
      daysAgo,
    ])
  ).rows[0].d;

const num = (v: number | string | null) => (v === null ? null : Number(v));

describe("launch_metrics surface", () => {
  test("security definer, pinned search_path, service_role only", async () => {
    expect(await exists()).toBe(true);
    const res = await db.query<{ secdef: boolean; cfg: string[] | null }>(
      `select prosecdef as secdef, proconfig as cfg from pg_proc where oid = to_regprocedure('public.launch_metrics()')`,
    );
    expect(res.rows[0].secdef).toBe(true);
    expect((res.rows[0].cfg ?? []).some((c) => c.startsWith("search_path="))).toBe(true);
    const priv = await db.query<{ anon: boolean; auth: boolean; svc: boolean }>(
      `select has_function_privilege('anon', 'public.launch_metrics()', 'execute') as anon,
              has_function_privilege('authenticated', 'public.launch_metrics()', 'execute') as auth,
              has_function_privilege('service_role', 'public.launch_metrics()', 'execute') as svc`,
    );
    expect(priv.rows[0]).toEqual({ anon: false, auth: false, svc: true });
  });

  test("anon gets permission denied", async () => {
    const err = await errorOf(asUser(db, null, `select public.launch_metrics()`));
    expect(err?.message ?? "").toMatch(/permission denied/i);
  });

  test("authenticated gets permission denied", async () => {
    const a = await makeUser(db, "alice");
    const err = await errorOf(asUser(db, a, `select public.launch_metrics()`));
    expect(err?.message ?? "").toMatch(/permission denied/i);
  });

  test("service_role can call it", async () => {
    expect(await exists()).toBe(true);
    const rows = await db.transaction(async (tx) => {
      await tx.exec(`set local role service_role`);
      return (await tx.query<{ m: unknown }>(`select public.launch_metrics() as m`)).rows;
    });
    expect(rows.length).toBe(1);
    expect(rows[0].m).not.toBeNull();
  });
});

describe("launch_metrics numbers", () => {
  test("empty: zero signups, null shares and retention", async () => {
    expect(await exists()).toBe(true);
    const m = await metrics();
    expect(Number(m.total_signups)).toBe(0);
    expect(m.signups_per_day).toEqual([]);
    expect(m.first_duel_share).toBeNull();
    expect(m.first_sprint_share).toBeNull();
    expect(m.d1_retention).toBeNull();
    expect(m.d7_retention).toBeNull();
    expect(m.d30_retention).toBeNull();
  });

  test("small seeded cohort gives exact numbers", async () => {
    expect(await exists()).toBe(true);
    const alice = await makeUser(db, "alice");
    const bobby = await makeUser(db, "bobby");
    const carol = await makeUser(db, "carol");
    const david = await makeUser(db, "david");
    const erin = await makeUser(db, "erinn");
    const frank = await makeUser(db, "frank");
    const grace = await makeUser(db, "grace");

    // alice: 40 days old, returns on D1, D7, D30 exactly.
    await ev(alice, "signup", 40);
    await ev(alice, "visit", 39);
    await ev(alice, "visit", 33);
    await ev(alice, "visit", 10);
    await ev(alice, "first_duel", 40);
    await ev(alice, "first_sprint", 39);

    // bobby: 40 days old, signs up at 23:59 UTC; visits only on D2 (just after midnight), D8 and D29.
    await ev(bobby, "signup", 40, "23:59:00");
    await ev(bobby, "visit", 38, "00:00:30");
    await ev(bobby, "visit", 32);
    await ev(bobby, "visit", 11);
    await ev(bobby, "first_duel", 38);

    // carol: 10 days old (too young for D30), visits D1 at 23:59:59 and D7.
    await ev(carol, "signup", 10, "00:00:10");
    await ev(carol, "visit", 9, "23:59:59");
    await ev(carol, "visit", 3);
    await ev(carol, "first_duel", 9);

    // david: exactly 7 days old (eligible for D7), visits only on D6.
    await ev(david, "signup", 7);
    await ev(david, "visit", 1);
    await ev(david, "first_sprint", 6);

    // erin: 6 days old (not eligible for D7), visits D6 (today).
    await ev(erin, "signup", 6);
    await ev(erin, "visit", 0);

    // frank: signed up today (not eligible for D1).
    await ev(frank, "signup", 0);

    // grace: no signup event, ignored everywhere.
    await ev(grace, "first_duel", 20);
    await ev(grace, "first_sprint", 20);
    await ev(grace, "visit", 19);

    const m = await metrics();
    expect(Number(m.total_signups)).toBe(6);

    const perDay = m.signups_per_day.map((r) => ({ day: String(r.day), count: Number(r.count) }));
    expect(perDay).toEqual([
      { day: await dayStr(40), count: 2 },
      { day: await dayStr(10), count: 1 },
      { day: await dayStr(7), count: 1 },
      { day: await dayStr(6), count: 1 },
      { day: await dayStr(0), count: 1 },
    ]);

    // first_duel: alice, bobby, carol of 6 signups (grace ignored).
    expect(num(m.first_duel_share)).toBeCloseTo(3 / 6, 3);
    // first_sprint: alice, david of 6.
    expect(num(m.first_sprint_share)).toBeCloseTo(2 / 6, 3);
    // D1: eligible alice, bobby, carol, david, erin (frank too young); hits alice, carol.
    expect(num(m.d1_retention)).toBeCloseTo(2 / 5, 3);
    // D7: eligible alice, bobby, carol, david (erin 6 days old excluded); hits alice, carol.
    expect(num(m.d7_retention)).toBeCloseTo(2 / 4, 3);
    // D30: eligible alice, bobby (carol 10 days old excluded); hits alice.
    expect(num(m.d30_retention)).toBeCloseTo(1 / 2, 3);
  });

  test("retention is null when no cohort is old enough", async () => {
    expect(await exists()).toBe(true);
    const a = await makeUser(db, "alice");
    await ev(a, "signup", 3);
    await ev(a, "visit", 2);
    const m = await metrics();
    expect(Number(m.total_signups)).toBe(1);
    expect(num(m.d1_retention)).toBeCloseTo(1, 3);
    expect(m.d7_retention).toBeNull();
    expect(m.d30_retention).toBeNull();
    expect(num(m.first_duel_share)).toBe(0);
  });
});
