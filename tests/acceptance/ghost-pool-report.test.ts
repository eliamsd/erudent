import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import { answerFor, asUser, createDb, makeUser, rpc, seedQuestions, startedAgo, type Db } from "../db/harness";

// ghost_pool_report: per 100-Elo band, how many recorded runs the ghost fallback could use.

type Band = { band_low: number; band_high: number; usable_runs: number; distinct_players: number; thin: boolean };

let db: Db;

beforeEach(async () => {
  db = await createDb();
  await seedQuestions(db, 10);
}, 180_000);

const LOWS = [800, 900, 1000, 1100, 1200, 1300, 1400, 1500];

const fnExists = async () =>
  (
    await db.query<{ n: number }>(
      `select count(*)::int n from pg_proc where proname = 'ghost_pool_report' and pronamespace = 'public'::regnamespace`,
    )
  ).rows[0].n;

/** The report as service_role, sorted by band. */
async function report(pMin?: number) {
  expect(await fnExists(), "public.ghost_pool_report exists").toBe(1);
  const rows = await db.transaction(async (tx) => {
    await tx.exec(`set local role service_role`);
    const res =
      pMin === undefined
        ? await tx.query<Band>(`select * from public.ghost_pool_report()`)
        : await tx.query<Band>(`select * from public.ghost_pool_report($1)`, [pMin]);
    return res.rows;
  });
  return [...rows].sort((x, y) => x.band_low - y.band_low);
}

/** usable_runs per band, in LOWS order. */
const usable = (rows: Band[]) => rows.map((r) => Number(r.usable_runs));

/** A finished ranked duel: `a` answers all three slots, `b` answers the first `bAnswers` (wrong). */
async function duel(a: string, b: string, bAnswers = 3) {
  expect(await rpc(db, a, "join_queue")).toBeNull();
  const mid = await rpc<string>(db, b, "join_queue");
  expect(mid).toBeTruthy();
  await startedAgo(db, mid, 60);
  const slots = ["A", "B", "C"];
  for (const slot of slots) await rpc(db, a, "submit_answer", [mid, slot, await answerFor(db, mid, slot)]);
  for (const slot of slots.slice(0, bAnswers)) {
    const ans = await answerFor(db, mid, slot);
    await rpc(db, b, "submit_answer", [mid, slot, String(Number(ans) + 1)]);
  }
  await startedAgo(db, mid, 400);
  await rpc(db, a, "finish_match", [mid]);
  const st = await db.query<{ status: string; mode: string }>(`select status, mode from matches where id = $1`, [mid]);
  expect(st.rows[0]).toEqual({ status: "finished", mode: "ranked" });
  return mid;
}

/** alice (900) beats bob (1100); both answered. */
async function aliceBob(bAnswers = 3) {
  const a = await makeUser(db, "alice", 900);
  const b = await makeUser(db, "bob", 1100);
  const mid = await duel(a, b, bAnswers);
  return { a, b, mid };
}

// alice 900 counts where the band middle is in 500..1300 (bands 800..1200);
// bob 1100 counts where it is in 700..1500 (bands 800..1400).
const ALICE_BOB = [2, 2, 2, 2, 2, 1, 1, 0];

describe("ghost_pool_report", () => {
  test("an empty database reports all eight bands as thin", async () => {
    const rows = await report();
    expect(rows.map((r) => [r.band_low, r.band_high])).toEqual(LOWS.map((l) => [l, l + 100]));
    expect(usable(rows)).toEqual(LOWS.map(() => 0));
    expect(rows.map((r) => Number(r.distinct_players))).toEqual(LOWS.map(() => 0));
    expect(rows.every((r) => r.thin === true)).toBe(true);
  });

  test("returns only the five report columns", async () => {
    await aliceBob();
    const rows = await report();
    expect(Object.keys(rows[0]).sort()).toEqual(["band_high", "band_low", "distinct_players", "thin", "usable_runs"]);
  });

  test("seeded runs land in every band within 400 of the band middle", async () => {
    await aliceBob();
    const rows = await report(2);
    expect(usable(rows)).toEqual(ALICE_BOB);
    expect(rows.map((r) => Number(r.distinct_players))).toEqual(ALICE_BOB);
    expect(rows.map((r) => r.thin)).toEqual(ALICE_BOB.map((n) => n < 2));
  });

  test("distinct_players counts each player once", async () => {
    const { a } = await aliceBob();
    const c = await makeUser(db, "carol", 1000);
    await duel(a, c);
    const band800 = (await report()).find((r) => r.band_low === 800)!;
    expect(Number(band800.usable_runs)).toBe(4);
    expect(Number(band800.distinct_players)).toBe(3);
  });

  test("a run with zero answers is not counted", async () => {
    await aliceBob(0);
    expect(usable(await report())).toEqual([1, 1, 1, 1, 1, 0, 0, 0]);
  });

  test("forfeited matches are not counted", async () => {
    const { a, mid } = await aliceBob();
    await db.query(`update matches set forfeited_by = $2 where id = $1`, [mid, a]);
    expect(usable(await report())).toEqual(LOWS.map(() => 0));
  });

  test("unfinished matches are not counted", async () => {
    const { mid } = await aliceBob();
    await db.query(`update matches set status = 'active' where id = $1`, [mid]);
    expect(usable(await report())).toEqual(LOWS.map(() => 0));
  });

  test("ghost player rows are not counted", async () => {
    const { b, mid } = await aliceBob();
    await db.query(`update match_players set is_ghost = true where match_id = $1 and user_id = $2`, [mid, b]);
    expect(usable(await report())).toEqual([1, 1, 1, 1, 1, 0, 0, 0]);
  });

  test("runs outside every band's 400 Elo window are not counted", async () => {
    const d = await makeUser(db, "dave", 2050);
    const e = await makeUser(db, "erin", 2150);
    await duel(d, e);
    expect(usable(await report())).toEqual(LOWS.map(() => 0));
  });

  test("thin follows p_min, default 5", async () => {
    await aliceBob();
    expect((await report()).every((r) => r.thin)).toBe(true);
    expect((await report(1)).map((r) => r.thin)).toEqual([false, false, false, false, false, false, false, true]);
    expect((await report(0)).some((r) => r.thin)).toBe(false);
  });

  test("anon and authenticated get permission denied; service_role can execute", async () => {
    expect(await fnExists()).toBe(1);
    const u = await makeUser(db, "alice");
    await expect(asUser(db, null, `select * from public.ghost_pool_report()`)).rejects.toThrow(/permission denied/);
    await expect(asUser(db, u, `select * from public.ghost_pool_report()`)).rejects.toThrow(/permission denied/);
    const g = await db.query<{ svc: boolean }>(
      `select has_function_privilege('service_role', 'public.ghost_pool_report(int)', 'execute') as svc`,
    );
    expect(g.rows[0].svc).toBe(true);
  });
});

describe("files", () => {
  test("migration, db tests and doc exist", () => {
    const mig = join(__dirname, "../../supabase/migrations/20261228140000_ghost_pool_report.sql");
    expect(existsSync(mig)).toBe(true);
    expect(readFileSync(mig, "utf8")).toMatch(/ghost_pool_report/);
    const dbTest = join(__dirname, "../db/ghost_pool.test.ts");
    expect(existsSync(dbTest)).toBe(true);
    expect(readFileSync(dbTest, "utf8")).toMatch(/ghost_pool_report/);
    const doc = join(__dirname, "../../docs/ghost-pool.md");
    expect(existsSync(doc)).toBe(true);
    const text = readFileSync(doc, "utf8");
    expect(text).toMatch(/ghost_pool_report/);
    expect(text).toMatch(/thin/);
  });
});
