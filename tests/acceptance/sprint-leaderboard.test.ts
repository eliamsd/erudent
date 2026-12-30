import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import { DEFAULT_SPRINT_SETTINGS } from "@/lib/sprint";
import { asUser, createDb, makeUser, type Db } from "../db/harness";

// get_sprint_leaderboard: verified runs only, one row per player, week filter, bans, ties, limit, no private data.

type Row = { place: number; username: string; best_score: number; runs: number; achieved_at: Date | null };

let db: Db;

beforeEach(async () => {
  db = await createDb();
}, 180_000);

const fnExists = async () =>
  (
    await db.query<{ n: number }>(
      `select count(*)::int n from pg_proc where proname = 'get_sprint_leaderboard' and pronamespace = 'public'::regnamespace`,
    )
  ).rows[0].n;

type RunOpts = {
  status?: string;
  preset?: string;
  hoursAgo?: number;
  seed?: string;
  meta?: unknown;
  keylog?: unknown;
};

/** Insert one Sprint run that was submitted `hoursAgo` hours ago (default 1). Returns its id. */
async function addRun(user: string, score: number, o: RunOpts = {}) {
  const res = await db.query<{ id: string }>(
    `insert into sprint_runs (user_id, seed, settings, preset, score, duration_sec, submitted_at, ended_at, status, client_meta, keylog)
     values ($1, $2, $3::text::jsonb, $4, $5, 120,
             now() - make_interval(hours => $6::int), now() - make_interval(hours => $6::int),
             $7, $8::text::jsonb, $9::text::jsonb)
     returning id`,
    [
      user,
      o.seed ?? "seed",
      JSON.stringify(DEFAULT_SPRINT_SETTINGS),
      o.preset ?? "zetamac",
      score,
      o.hoursAgo ?? 1,
      o.status ?? "verified",
      JSON.stringify(o.meta ?? {}),
      JSON.stringify(o.keylog ?? []),
    ],
  );
  return res.rows[0].id;
}

async function board(preset: string = "zetamac", period: string = "all", limit: number = 100) {
  expect(await fnExists(), "public.get_sprint_leaderboard exists").toBe(1);
  return asUser<Row>(db, null, `select * from public.get_sprint_leaderboard($1, $2, $3)`, [preset, period, limit]);
}

const submittedAt = async (id: string) =>
  (await db.query<{ t: Date }>(`select submitted_at as t from sprint_runs where id = $1`, [id])).rows[0].t;

const ban = (user: string) =>
  db.query(
    `insert into bans (user_id, starts_at, ends_at, flag_count) values ($1, now() - interval '1 minute', null, 9)`,
    [user],
  );

describe("get_sprint_leaderboard", () => {
  test("exists, has the documented defaults and anon + authenticated can call it", async () => {
    expect(await fnExists()).toBe(1);
    const a = await makeUser(db, "alice");
    await addRun(a, 12);
    const anon = await asUser<Row>(db, null, `select * from public.get_sprint_leaderboard()`);
    expect(anon.map((r) => [r.username, r.best_score])).toEqual([["alice", 12]]);
    const authd = await asUser<Row>(db, a, `select * from public.get_sprint_leaderboard()`);
    expect(authd.map((r) => r.username)).toEqual(["alice"]);
  });

  test("pending, rejected and expired runs never appear", async () => {
    const p = await makeUser(db, "alice");
    const r = await makeUser(db, "bob");
    const e = await makeUser(db, "carol");
    const v = await makeUser(db, "dave");
    await addRun(p, 99, { status: "pending" });
    await addRun(r, 98, { status: "rejected" });
    await addRun(e, 97, { status: "expired" });
    await addRun(v, 5);
    await addRun(v, 90, { status: "rejected" });
    const rows = await board();
    expect(rows.map((x) => ({ place: x.place, username: x.username, best_score: x.best_score, runs: x.runs }))).toEqual([
      { place: 1, username: "dave", best_score: 5, runs: 1 },
    ]);
  });

  test("one row per player with their best score, run count and when they got it", async () => {
    const a = await makeUser(db, "alice");
    const b = await makeUser(db, "bob");
    await addRun(a, 10, { hoursAgo: 5 });
    const best = await addRun(a, 30, { hoursAgo: 4 });
    await addRun(a, 20, { hoursAgo: 3 });
    await addRun(b, 25);
    const rows = await board();
    expect(rows.map((x) => ({ place: x.place, username: x.username, best_score: x.best_score, runs: x.runs }))).toEqual([
      { place: 1, username: "alice", best_score: 30, runs: 3 },
      { place: 2, username: "bob", best_score: 25, runs: 1 },
    ]);
    expect(rows[0].achieved_at).toEqual(await submittedAt(best));
  });

  test("only runs of the requested preset count", async () => {
    const a = await makeUser(db, "alice");
    const b = await makeUser(db, "bob");
    await addRun(a, 50, { preset: "custom" });
    await addRun(b, 10);
    expect((await board("zetamac")).map((x) => [x.username, x.best_score])).toEqual([["bob", 10]]);
    expect((await board("custom")).map((x) => [x.username, x.best_score])).toEqual([["alice", 50]]);
  });

  test("the week filter leaves out runs from before the current ISO week", async () => {
    const a = await makeUser(db, "alice");
    const b = await makeUser(db, "bob");
    await addRun(a, 50, { hoursAgo: 8 * 24 }); // always before this week's Monday 00:00 UTC
    await addRun(a, 10, { hoursAgo: 0 });
    await addRun(b, 20, { hoursAgo: 0 });
    await addRun(b, 99, { hoursAgo: 15 * 24 });

    const week = await board("zetamac", "week");
    expect(week.map((x) => ({ place: x.place, username: x.username, best_score: x.best_score, runs: x.runs }))).toEqual([
      { place: 1, username: "bob", best_score: 20, runs: 1 },
      { place: 2, username: "alice", best_score: 10, runs: 1 },
    ]);

    const all = await board("zetamac", "all");
    expect(all.map((x) => ({ username: x.username, best_score: x.best_score, runs: x.runs }))).toEqual([
      { username: "bob", best_score: 99, runs: 2 },
      { username: "alice", best_score: 50, runs: 2 },
    ]);
  });

  test("a period other than 'all' or 'week' is refused", async () => {
    expect(await fnExists()).toBe(1);
    await expect(board("zetamac", "month")).rejects.toThrow(/invalid_period/);
  });

  test("banned players are hidden and places stay dense", async () => {
    const a = await makeUser(db, "alice");
    const b = await makeUser(db, "bob");
    await addRun(a, 80);
    await addRun(b, 40);
    await ban(a);
    const rows = await board();
    expect(rows.map((x) => ({ place: x.place, username: x.username }))).toEqual([{ place: 1, username: "bob" }]);
  });

  test("ties order by the earliest run, also inside one player's runs", async () => {
    const a = await makeUser(db, "alice");
    const b = await makeUser(db, "bob");
    await addRun(a, 30, { hoursAgo: 48 });
    const bFirst = await addRun(b, 30, { hoursAgo: 72 });
    await addRun(b, 30, { hoursAgo: 10 });
    const rows = await board();
    expect(rows.map((x) => ({ place: x.place, username: x.username, runs: x.runs }))).toEqual([
      { place: 1, username: "bob", runs: 2 },
      { place: 2, username: "alice", runs: 1 },
    ]);
    expect(rows[0].achieved_at).toEqual(await submittedAt(bFirst));
  });

  test("the limit is clamped to 1..100", async () => {
    for (let i = 0; i < 101; i++) {
      const u = await makeUser(db, `racer${i}`);
      await addRun(u, i + 1);
    }
    expect(await board("zetamac", "all", 0)).toHaveLength(1);
    expect(await board("zetamac", "all", -5)).toHaveLength(1);
    expect(await board("zetamac", "all", 3)).toHaveLength(3);
    const big = await board("zetamac", "all", 1000);
    expect(big).toHaveLength(100);
    expect(big[0]).toMatchObject({ place: 1, username: "racer100", best_score: 101 });
    expect(await asUser<Row>(db, null, `select * from public.get_sprint_leaderboard()`)).toHaveLength(100);
  }, 300_000);

  test("returns only the five public columns and no private run data", async () => {
    const a = await makeUser(db, "alice");
    await addRun(a, 33, {
      seed: "SECRETSEED",
      meta: { user_agent: "SECRETAGENT", tab_switches: 0 },
      keylog: [{ t_ms: 1, key: "SECRETKEY" }],
    });
    const rows = await board();
    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0]).sort()).toEqual(["achieved_at", "best_score", "place", "runs", "username"]);
    const text = JSON.stringify(rows);
    for (const secret of ["SECRETSEED", "SECRETAGENT", "SECRETKEY", a]) expect(text).not.toContain(secret);
  });
});

describe("files", () => {
  test("the migration and the db tests exist", () => {
    const mig = join(__dirname, "../../supabase/migrations/20261228130000_sprint_leaderboard.sql");
    expect(existsSync(mig)).toBe(true);
    expect(readFileSync(mig, "utf8")).toMatch(/get_sprint_leaderboard/);
    const dbTest = join(__dirname, "../db/sprint_leaderboard.test.ts");
    expect(existsSync(dbTest)).toBe(true);
    expect(readFileSync(dbTest, "utf8")).toMatch(/get_sprint_leaderboard/);
  });
});
