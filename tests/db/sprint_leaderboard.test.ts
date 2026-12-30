import { beforeAll, describe, expect, test } from "vitest";
import { DEFAULT_SPRINT_SETTINGS } from "@/lib/sprint";
import { asUser, createDb, makeUser, type Db } from "./harness";

// get_sprint_leaderboard: verified only, best per player, week filter, bans, ties, limit, columns, bad period.

type Row = { place: number; username: string; best_score: number; runs: number; achieved_at: Date | null };

let db: Db;
let users = 0;

beforeAll(async () => {
  db = await createDb();
}, 180_000);

const preset = "zetamac";

const user = (name: string) => makeUser(db, `${name}${users++}`);

async function addRun(uid: string, score: number, preset: string, hoursAgo = 1, status = "verified") {
  const res = await db.query<{ id: string; submitted_at: Date }>(
    `insert into sprint_runs (user_id, seed, settings, preset, score, duration_sec, submitted_at, status)
     values ($1, 'seed', $2::text::jsonb, $3, $4, 120, now() - make_interval(hours => $5::int), $6)
     returning id, submitted_at`,
    [uid, JSON.stringify(DEFAULT_SPRINT_SETTINGS), preset, score, hoursAgo, status],
  );
  return res.rows[0];
}

const board = (preset: string, period = "all", limit = 100) =>
  asUser<Row>(db, null, `select * from public.get_sprint_leaderboard($1, $2, $3)`, [preset, period, limit]);

/** Start each test from no runs, so presets can be reused. */
async function reset() {
  await db.query(`delete from sprint_runs`);
  await db.query(`delete from bans`);
}

describe("get_sprint_leaderboard", () => {
  test("pending and rejected runs never appear", async () => {
    await reset();
    const a = await user("pend");
    const b = await user("rej");
    const c = await user("ver");
    await addRun(a, 90, preset, 1, "pending");
    await addRun(b, 80, preset, 1, "rejected");
    await addRun(c, 7, preset);
    const rows = await board(preset);
    expect(rows.map((r) => [r.place, r.best_score, r.runs])).toEqual([[1, 7, 1]]);
  });

  test("one row per player with their best score", async () => {
    await reset();
    const a = await user("best");
    await addRun(a, 10, preset, 3);
    const top = await addRun(a, 40, preset, 2);
    await addRun(a, 20, preset, 1);
    const rows = await board(preset);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ place: 1, best_score: 40, runs: 3 });
    expect(rows[0].achieved_at).toEqual(top.submitted_at);
  });

  test("the week filter excludes older runs", async () => {
    await reset();
    const a = await user("week");
    await addRun(a, 99, preset, 8 * 24);
    await addRun(a, 5, preset, 0);
    expect((await board(preset, "week")).map((r) => [r.best_score, r.runs])).toEqual([[5, 1]]);
    expect((await board(preset, "all")).map((r) => [r.best_score, r.runs])).toEqual([[99, 2]]);
  });

  test("banned players are hidden", async () => {
    await reset();
    const a = await user("banned");
    const b = await user("clean");
    await addRun(a, 50, preset);
    await addRun(b, 10, preset);
    await db.query(
      `insert into bans (user_id, starts_at, ends_at, flag_count) values ($1, now() - interval '1 minute', null, 9)`,
      [a],
    );
    const rows = await board(preset);
    expect(rows.map((r) => [r.place, r.best_score])).toEqual([[1, 10]]);
  });

  test("ties order by the earliest run", async () => {
    await reset();
    const late = await user("late");
    const early = await user("early");
    await addRun(late, 30, preset, 5);
    const first = await addRun(early, 30, preset, 50);
    await addRun(early, 30, preset, 1);
    const rows = await board(preset);
    expect(rows.map((r) => [r.place, r.runs])).toEqual([
      [1, 2],
      [2, 1],
    ]);
    expect(rows[0].achieved_at).toEqual(first.submitted_at);
  });

  test("the limit is clamped", async () => {
    await reset();
    for (let i = 0; i < 3; i++) await addRun(await user("lim"), i + 1, preset);
    expect(await board(preset, "all", 0)).toHaveLength(1);
    expect(await board(preset, "all", -1)).toHaveLength(1);
    expect(await board(preset, "all", 2)).toHaveLength(2);
    expect(await board(preset, "all", 1000)).toHaveLength(3);
  });

  test("only the five column names come back", async () => {
    await reset();
    await addRun(await user("cols"), 3, preset);
    const rows = await board(preset);
    expect(Object.keys(rows[0]).sort()).toEqual(["achieved_at", "best_score", "place", "runs", "username"]);
  });

  test("invalid_period is raised", async () => {
    await expect(board("zetamac", "month")).rejects.toThrow(/invalid_period/);
    await expect(asUser(db, null, `select * from public.get_sprint_leaderboard('zetamac', null, 10)`)).rejects.toThrow(
      /invalid_period/,
    );
  });
});
