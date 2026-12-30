import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import { answerFor, answerKeysIn, createDb, makeUser, rpc, seedQuestions, startedAgo, type Db } from "../db/harness";

// Medicine ranked: join_queue(p_discipline) gated on active + ranked, same-discipline pairing on the
// medicine rating, ranked-pool medicine questions only, Elo K=32 on discipline_ratings('medicine') only.

const MIGRATION = "20261229120000_medicine_ranked.sql";

let db: Db;

beforeEach(async () => {
  db = await createDb();
  await seedQuestions(db, 5, "ranked"); // math ranked
}, 180_000);

async function addMedicine(pool: "ranked" | "practice", active = true, perTier = 3) {
  for (let t = 1; t <= 6; t++) {
    for (let i = 1; i <= perTier; i++) {
      await db.query(
        `insert into questions (tier, topic, prompt, answer, solution, pool, discipline, choices, active)
         values ($1, 'Cardiology', $2, '2', 'because', $3, 'medicine', '["w","x","y","z"]'::jsonb, $4)`,
        [t, `Medicine ${pool} ${active ? "on" : "off"} tier ${t} #${i}`, pool, active],
      );
    }
  }
}

const enableMedicineRanked = () => db.query(`update disciplines set active = true, ranked = true where id = 'medicine'`);
const joinMed = (uid: string) => rpc<string | null>(db, uid, "join_queue", ["medicine"]);
const joinMath = (uid: string) => rpc<string | null>(db, uid, "join_queue");
const count = async (sql: string, params: unknown[] = []) =>
  (await db.query<{ n: number }>(`select count(*)::int n from ${sql}`, params)).rows[0].n;
const matchRow = async (mid: string) =>
  (await db.query<{ mode: string; discipline: string }>(`select mode, discipline from matches where id = $1`, [mid])).rows[0];
const profile = async (uid: string) =>
  (
    await db.query<{ elo: number; matches_played: number; wins: number; losses: number; draws: number }>(
      `select elo, matches_played, wins, losses, draws from profiles where id = $1`,
      [uid],
    )
  ).rows[0];
const medRating = async (uid: string) =>
  (
    await db.query<{ rating: number; games: number }>(
      `select rating, games from discipline_ratings where user_id = $1 and discipline = 'medicine'`,
      [uid],
    )
  ).rows[0];

/** Alice answers every slot right, Bob answers nothing; then the clock runs out and the match is finished. */
async function playOut(mid: string, a: string) {
  await startedAgo(db, mid, 60);
  for (const slot of ["A", "B", "C"]) await rpc(db, a, "submit_answer", [mid, slot, await answerFor(db, mid, slot)]);
  await startedAgo(db, mid, 400);
  await rpc(db, a, "finish_match", [mid]);
  const st = await db.query<{ status: string }>(`select status from matches where id = $1`, [mid]);
  expect(st.rows[0].status).toBe("finished");
}

describe("migration", () => {
  test("ships as one new migration file", () => {
    expect(existsSync(join(__dirname, "../../supabase/migrations", MIGRATION))).toBe(true);
  });
});

describe("setting off: the medicine queue is refused before any write", () => {
  test("inactive or unranked medicine and unknown ids are rejected", async () => {
    await addMedicine("ranked");
    const u = await makeUser(db, "medfan");
    await expect(joinMed(u)).rejects.toThrow("discipline_disabled");
    await db.query(`update disciplines set active = true where id = 'medicine'`); // active but not ranked
    await expect(joinMed(u)).rejects.toThrow("discipline_disabled");
    await db.query(`update disciplines set active = false, ranked = true where id = 'medicine'`);
    await expect(joinMed(u)).rejects.toThrow("discipline_disabled");
    await expect(rpc(db, u, "join_queue", ["law"])).rejects.toThrow("invalid_discipline");
    await expect(rpc(db, u, "join_queue", [""])).rejects.toThrow("invalid_discipline");
    await expect(rpc(db, u, "join_queue", [null])).rejects.toThrow("invalid_discipline");
    expect(await count(`queue where user_id = $1`, [u])).toBe(0);
    const r = await db.query<{ ranked: boolean }>(`select ranked from disciplines where id = 'medicine'`);
    expect(r.rows[0].ranked).toBe(true);
  }, 180_000);
});

describe("setting on: medicine players pair on the medicine rating", () => {
  test("two medicine players get a ranked medicine match with only ranked, active medicine questions", async () => {
    await enableMedicineRanked();
    await addMedicine("ranked");
    await addMedicine("practice");
    await addMedicine("ranked", false);
    const a = await makeUser(db, "alice", 1600); // math Elo far away; medicine rating is the default 900
    const b = await makeUser(db, "bob", 900);
    expect(await joinMed(a)).toBeNull();
    const mid = await joinMed(b);
    expect(mid).toBeTruthy();
    expect(await matchRow(mid as string)).toEqual({ mode: "ranked", discipline: "medicine" });
    const qs = await db.query<{ discipline: string; pool: string; active: boolean }>(
      `select q.discipline, q.pool, q.active from match_questions mq join questions q on q.id = mq.question_id
        where mq.match_id = $1`,
      [mid],
    );
    expect(qs.rows).toHaveLength(3);
    for (const q of qs.rows) expect(q).toEqual({ discipline: "medicine", pool: "ranked", active: true });
    const eb = await db.query<{ elo_before: number }>(`select elo_before from match_players where match_id = $1`, [mid]);
    expect(eb.rows.map((r) => r.elo_before)).toEqual([900, 900]);
    expect(await count(`queue`)).toBe(0);
  }, 180_000);

  test("the medicine queue never pairs with the math queue", async () => {
    await enableMedicineRanked();
    await addMedicine("ranked");
    const dana = await makeUser(db, "dana");
    const carl = await makeUser(db, "carl");
    expect(await joinMed(dana)).toBeNull();
    expect(await joinMath(carl)).toBeNull();
    expect(await count(`queue`)).toBe(2);
    const erin = await makeUser(db, "erin");
    const mathMid = await joinMath(erin);
    expect(mathMid).toBeTruthy();
    expect((await matchRow(mathMid as string)).discipline).toBe("math");
    expect(await count(`match_players where match_id = $1 and user_id = $2`, [mathMid, carl])).toBe(1);
    const frank = await makeUser(db, "frank");
    const medMid = await joinMed(frank);
    expect(medMid).toBeTruthy();
    expect((await matchRow(medMid as string)).discipline).toBe("medicine");
    expect(await count(`match_players where match_id = $1 and user_id = $2`, [medMid, dana])).toBe(1);
  }, 180_000);

  test("get_match shows choices but never the answer before the match ends", async () => {
    await enableMedicineRanked();
    await addMedicine("ranked");
    const a = await makeUser(db, "alice");
    const b = await makeUser(db, "bob");
    await joinMed(a);
    const mid = (await joinMed(b)) as string;
    await startedAgo(db, mid, 60);
    const before = await rpc<{ questions: Array<{ choices?: unknown[] }> }>(db, a, "get_match", [mid]);
    expect(before.questions).toHaveLength(3);
    for (const q of before.questions) expect(q.choices).toEqual(["w", "x", "y", "z"]);
    expect(answerKeysIn(before.questions)).toEqual([]);
    await rpc(db, a, "submit_answer", [mid, "A", await answerFor(db, mid, "A")]);
    const after = await rpc<{ questions: unknown[] }>(db, b, "get_match", [mid]);
    expect(answerKeysIn(after.questions)).toEqual([]);
  }, 180_000);
});

describe("ratings", () => {
  test("medicine results move only the medicine rating (K=32), never profiles", async () => {
    await enableMedicineRanked();
    await addMedicine("ranked");
    const a = await makeUser(db, "alice", 1600, 3);
    const b = await makeUser(db, "bob", 900, 0);
    await joinMed(a);
    const mid = (await joinMed(b)) as string;
    await playOut(mid, a);
    expect(await medRating(a)).toEqual({ rating: 916, games: 1 });
    expect(await medRating(b)).toEqual({ rating: 884, games: 1 });
    const res = await db.query<{ user_id: string; result: string; elo_after: number }>(
      `select user_id, result, elo_after from match_players where match_id = $1`,
      [mid],
    );
    const byUser = Object.fromEntries(res.rows.map((r) => [r.user_id, r]));
    expect(byUser[a]).toMatchObject({ result: "win", elo_after: 916 });
    expect(byUser[b]).toMatchObject({ result: "loss", elo_after: 884 });
    expect(await profile(a)).toEqual({ elo: 1600, matches_played: 3, wins: 0, losses: 0, draws: 0 });
    expect(await profile(b)).toEqual({ elo: 900, matches_played: 0, wins: 0, losses: 0, draws: 0 });
    expect(await count(`discipline_ratings where discipline <> 'medicine'`)).toBe(0);
  }, 180_000);

  test("math is unaffected: math duels still move profiles Elo and no discipline rating", async () => {
    await enableMedicineRanked();
    await addMedicine("ranked");
    const a = await makeUser(db, "alice");
    const b = await makeUser(db, "bob");
    expect(await joinMath(a)).toBeNull();
    const mid = (await joinMath(b)) as string;
    expect(mid).toBeTruthy();
    expect(await matchRow(mid)).toEqual({ mode: "ranked", discipline: "math" });
    const qs = await db.query<{ discipline: string; pool: string }>(
      `select q.discipline, q.pool from match_questions mq join questions q on q.id = mq.question_id where mq.match_id = $1`,
      [mid],
    );
    for (const q of qs.rows) expect(q).toEqual({ discipline: "math", pool: "ranked" });
    await playOut(mid, a);
    expect(await profile(a)).toMatchObject({ elo: 940, matches_played: 1, wins: 1 });
    expect(await profile(b)).toMatchObject({ elo: 860, matches_played: 1, losses: 1 });
    expect(await count(`discipline_ratings`)).toBe(0);
  }, 180_000);
});

describe("grants and db tests", () => {
  test("join_queue(text) is for signed-in players only; join_queue() unchanged", async () => {
    const g = await db.query<{ anon: boolean; authd: boolean; mathAuthd: boolean }>(
      `select has_function_privilege('anon', 'public.join_queue(text)', 'execute') as anon,
              has_function_privilege('authenticated', 'public.join_queue(text)', 'execute') as authd,
              has_function_privilege('authenticated', 'public.join_queue()', 'execute') as "mathAuthd"`,
    );
    expect(g.rows[0]).toEqual({ anon: false, authd: true, mathAuthd: true });
  }, 180_000);

  test("both public join_queue overloads keep the ban-gate grants", async () => {
    const fns = await db.query<{ args: string; anon: boolean; authd: boolean }>(
      `select pg_get_function_identity_arguments(p.oid) as args,
              has_function_privilege('anon', p.oid, 'execute') as anon,
              has_function_privilege('authenticated', p.oid, 'execute') as authd
         from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'join_queue'
        order by 1`,
    );
    expect(fns.rows).toEqual([
      { args: "", anon: false, authd: true },
      { args: "p_discipline text", anon: false, authd: true },
    ]);
  }, 180_000);

  test("tests/db/medicine_ranked.test.ts exists and exercises the medicine queue", () => {
    const file = join(__dirname, "../db/medicine_ranked.test.ts");
    expect(existsSync(file)).toBe(true);
    const src = readFileSync(file, "utf8");
    expect(src).toMatch(/join_queue/);
    expect(src).toMatch(/medicine/);
  });

  test("ban-gates grants test expects both join_queue overloads", () => {
    const src = readFileSync(join(__dirname, "ban-gates.test.ts"), "utf8");
    const rows = src.match(/\{\s*proname:\s*"join_queue",\s*anon:\s*false,\s*authd:\s*true\s*\}/g) ?? [];
    expect(rows).toHaveLength(2);
  });
});
