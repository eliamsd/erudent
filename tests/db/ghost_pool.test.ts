import { beforeEach, describe, expect, test } from "vitest";
import { answerFor, asUser, createDb, makeUser, rpc, seedQuestions, startedAgo, type Db } from "./harness";

// Ghost pool report (20261228140000_ghost_pool_report.sql): public.ghost_pool_report(p_min) counts,
// per 100-Elo band (lows 800..1500), the recorded runs find_ghost_source could use for a player at
// the band middle. Service role only; read-only.

type Band = { band_low: number; band_high: number; usable_runs: number; distinct_players: number; thin: boolean };

let db: Db;

beforeEach(async () => {
  db = await createDb();
  await seedQuestions(db);
}, 180_000);

const LOWS = [800, 900, 1000, 1100, 1200, 1300, 1400, 1500];

async function report(pMin?: number) {
  return db.transaction(async (tx) => {
    await tx.exec(`set local role service_role`);
    const res =
      pMin === undefined
        ? await tx.query<Band>(`select * from public.ghost_pool_report()`)
        : await tx.query<Band>(`select * from public.ghost_pool_report($1)`, [pMin]);
    return res.rows;
  });
}

const usable = (rows: Band[]) => rows.map((r) => Number(r.usable_runs));

/** A finished ranked duel. Each player answers the first N slots (wrong for the second player). */
async function recordedDuel(aElo: number, bElo: number, aAnswers: number, bAnswers: number, names = ["alice", "bob"]) {
  const a = await makeUser(db, names[0], aElo);
  const b = await makeUser(db, names[1], bElo);
  expect(await rpc(db, a, "join_queue")).toBeNull();
  // make sure the pair is formed whatever the gap
  await db.query(`update queue set joined_at = now() - interval '20 seconds' where user_id = $1`, [a]);
  const mid = await rpc<string>(db, b, "join_queue");
  expect(mid).toBeTruthy();
  await startedAgo(db, mid, 60);
  const slots = ["A", "B", "C"];
  for (const slot of slots.slice(0, aAnswers)) {
    await rpc(db, a, "submit_answer", [mid, slot, await answerFor(db, mid, slot)]);
  }
  for (const slot of slots.slice(0, bAnswers)) {
    const ans = await answerFor(db, mid, slot);
    await rpc(db, b, "submit_answer", [mid, slot, String(Number(ans) + 1)]);
  }
  await startedAgo(db, mid, 400);
  await rpc(db, a, "finish_match", [mid]);
  const st = await db.query<{ status: string }>(`select status from matches where id = $1`, [mid]);
  expect(st.rows[0].status).toBe("finished");
  return { a, b, mid };
}

const NONE = LOWS.map(() => 0);
const ALICE_BOB = [2, 2, 2, 2, 2, 1, 1, 0];

describe("ghost_pool_report", () => {
  test("an empty database reports all 8 bands as thin with 0 runs", async () => {
    const rows = await report();
    expect(rows.map((r) => [r.band_low, r.band_high])).toEqual(LOWS.map((l) => [l, l + 100]));
    expect(usable(rows)).toEqual(NONE);
    expect(rows.map((r) => Number(r.distinct_players))).toEqual(NONE);
    expect(rows.every((r) => r.thin)).toBe(true);
  });

  test("alice 900 + bob 1100 land in every band within 400 of the middle", async () => {
    await recordedDuel(900, 1100, 3, 3);
    const rows = await report();
    expect(Object.keys(rows[0]).sort()).toEqual(["band_high", "band_low", "distinct_players", "thin", "usable_runs"]);
    expect(usable(rows)).toEqual(ALICE_BOB);
    expect(rows.map((r) => Number(r.distinct_players))).toEqual(ALICE_BOB);
  });

  test("forfeited matches are not counted", async () => {
    const { a, mid } = await recordedDuel(900, 1100, 3, 3);
    await db.query(`update matches set forfeited_by = $2 where id = $1`, [mid, a]);
    expect(usable(await report())).toEqual(NONE);
  });

  test("unfinished matches are not counted", async () => {
    const { mid } = await recordedDuel(900, 1100, 3, 3);
    await db.query(`update matches set status = 'active' where id = $1`, [mid]);
    expect(usable(await report())).toEqual(NONE);
  });

  test("ghost player rows are not counted", async () => {
    const { b, mid } = await recordedDuel(900, 1100, 3, 3);
    await db.query(`update match_players set is_ghost = true where match_id = $1 and user_id = $2`, [mid, b]);
    expect(usable(await report())).toEqual([1, 1, 1, 1, 1, 0, 0, 0]);
  });

  test("a player with zero answers is not counted", async () => {
    await recordedDuel(900, 1100, 3, 0);
    expect(usable(await report())).toEqual([1, 1, 1, 1, 1, 0, 0, 0]);
  });

  test("a match with a question outside the active ranked pool is not counted", async () => {
    const { mid } = await recordedDuel(900, 1100, 3, 3);
    await db.query(
      `update questions set active = false where id = (select question_id from match_questions where match_id = $1 limit 1)`,
      [mid],
    );
    expect(usable(await report())).toEqual(NONE);
  });

  test("runs outside every band's window are not counted", async () => {
    await recordedDuel(2050, 2150, 3, 3, ["dave", "erin"]);
    expect(usable(await report())).toEqual(NONE);
  });

  test("the 400 Elo window is inclusive at the edges", async () => {
    // 450 is exactly 400 below band 800's middle (850); 1950 is exactly 400 above band 1500's (1550).
    const { a, b, mid } = await recordedDuel(900, 1100, 3, 3);
    await db.query(`update match_players set elo_before = 450 where match_id = $1 and user_id = $2`, [mid, a]);
    await db.query(`update match_players set elo_before = 1950 where match_id = $1 and user_id = $2`, [mid, b]);
    expect(usable(await report())).toEqual([1, 0, 0, 0, 0, 0, 0, 1]);
  });

  test("thin follows p_min (default 5)", async () => {
    await recordedDuel(900, 1100, 3, 3);
    expect((await report()).every((r) => r.thin)).toBe(true);
    expect((await report(2)).map((r) => r.thin)).toEqual(ALICE_BOB.map((n) => n < 2));
    expect((await report(1)).map((r) => r.thin)).toEqual([false, false, false, false, false, false, false, true]);
    expect((await report(0)).some((r) => r.thin)).toBe(false);
  });

  test("anon and authenticated get permission denied", async () => {
    const u = await makeUser(db, "alice");
    await expect(asUser(db, null, `select * from public.ghost_pool_report()`)).rejects.toThrow(/permission denied/);
    await expect(asUser(db, u, `select * from public.ghost_pool_report()`)).rejects.toThrow(/permission denied/);
  });
});
