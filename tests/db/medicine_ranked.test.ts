import { beforeEach, describe, expect, test } from "vitest";
import { answerFor, createDb, makeUser, rpc, seedQuestions, startedAgo, type Db } from "./harness";

// Medicine ranked (20261229120000_medicine_ranked.sql): join_queue(p_discipline) is gated on
// active + ranked, pairs on discipline_ratings, picks ranked-pool active medicine questions and
// moves only the medicine rating. Math is unchanged.

let db: Db;

beforeEach(async () => {
  db = await createDb();
  await seedQuestions(db, 5, "ranked");
}, 180_000);

const count = async (sql: string, params: unknown[] = []) =>
  (await db.query<{ n: number }>(`select count(*)::int n from ${sql}`, params)).rows[0].n;

async function addMedicine(pool: "ranked" | "practice", active = true) {
  for (let t = 1; t <= 6; t++) {
    for (let i = 1; i <= 3; i++) {
      await db.query(
        `insert into questions (tier, topic, prompt, answer, solution, pool, discipline, choices, active)
         values ($1, 'Cardiology', $2, '2', 'because', $3, 'medicine', '["w","x","y","z"]'::jsonb, $4)`,
        [t, `Med ${pool} ${active} ${t} ${i}`, pool, active],
      );
    }
  }
}

const enable = () => db.query(`update disciplines set active = true, ranked = true where id = 'medicine'`);

async function playOut(mid: string, winner: string) {
  await startedAgo(db, mid, 60);
  for (const slot of ["A", "B", "C"]) await rpc(db, winner, "submit_answer", [mid, slot, await answerFor(db, mid, slot)]);
  await startedAgo(db, mid, 400);
  await rpc(db, winner, "finish_match", [mid]);
}

describe("medicine ranked queue", () => {
  test("setting off rejects the queue", async () => {
    await addMedicine("ranked");
    const u = await makeUser(db, "alice");
    await expect(rpc(db, u, "join_queue", ["medicine"])).rejects.toThrow("discipline_disabled");
    await db.query(`update disciplines set active = true where id = 'medicine'`);
    await expect(rpc(db, u, "join_queue", ["medicine"])).rejects.toThrow("discipline_disabled");
    await expect(rpc(db, u, "join_queue", ["nope"])).rejects.toThrow("invalid_discipline");
    expect(await count(`queue`)).toBe(0);
  }, 180_000);

  test("setting on works", async () => {
    await enable();
    await addMedicine("ranked");
    const a = await makeUser(db, "alice", 1500);
    const b = await makeUser(db, "bob", 900);
    expect(await rpc(db, a, "join_queue", ["medicine"])).toBeNull();
    const mid = await rpc<string>(db, b, "join_queue", ["medicine"]);
    expect(mid).toBeTruthy();
    const m = await db.query(`select mode, discipline from matches where id = $1`, [mid]);
    expect(m.rows[0]).toEqual({ mode: "ranked", discipline: "medicine" });
    expect(await count(`queue`)).toBe(0);
  }, 180_000);

  test("only ranked-pool active medicine questions are picked", async () => {
    await enable();
    await addMedicine("ranked");
    await addMedicine("practice");
    await addMedicine("ranked", false);
    const a = await makeUser(db, "alice");
    const b = await makeUser(db, "bob");
    await rpc(db, a, "join_queue", ["medicine"]);
    const mid = await rpc<string>(db, b, "join_queue", ["medicine"]);
    const qs = await db.query(
      `select q.discipline, q.pool, q.active from match_questions mq join questions q on q.id = mq.question_id
        where mq.match_id = $1`,
      [mid],
    );
    expect(qs.rows).toHaveLength(3);
    for (const q of qs.rows) expect(q).toEqual({ discipline: "medicine", pool: "ranked", active: true });
  }, 180_000);

  test("medicine results move only the medicine rating", async () => {
    await enable();
    await addMedicine("ranked");
    const a = await makeUser(db, "alice", 1400);
    const b = await makeUser(db, "bob", 1000);
    await rpc(db, a, "join_queue", ["medicine"]);
    const mid = await rpc<string>(db, b, "join_queue", ["medicine"]);
    await playOut(mid, a);
    const r = await db.query<{ user_id: string; rating: number; games: number }>(
      `select user_id, rating, games from discipline_ratings where discipline = 'medicine' order by rating desc`,
    );
    expect(r.rows).toEqual([
      { user_id: a, rating: 916, games: 1 },
      { user_id: b, rating: 884, games: 1 },
    ]);
    const p = await db.query<{ elo: number; matches_played: number }>(
      `select elo, matches_played from profiles where id in ($1, $2) order by elo desc`,
      [a, b],
    );
    expect(p.rows).toEqual([
      { elo: 1400, matches_played: 0 },
      { elo: 1000, matches_played: 0 },
    ]);
  }, 180_000);

  test("math is unaffected", async () => {
    await enable();
    await addMedicine("ranked");
    const a = await makeUser(db, "alice");
    const b = await makeUser(db, "bob");
    expect(await rpc(db, a, "join_queue")).toBeNull();
    const mid = await rpc<string>(db, b, "join_queue", ["math"]);
    expect(mid).toBeTruthy();
    const m = await db.query<{ discipline: string }>(`select discipline from matches where id = $1`, [mid]);
    expect(m.rows[0].discipline).toBe("math");
    await playOut(mid, a);
    const p = await db.query<{ elo: number }>(`select elo from profiles where id = $1`, [a]);
    expect(p.rows[0].elo).toBe(940);
    expect(await count(`discipline_ratings`)).toBe(0);
  }, 180_000);
});
