import { beforeEach, describe, expect, test } from "vitest";
import { answerFor, createDb, makeUser, rpc, seedQuestions, startedAgo, type Db } from "./harness";

// ghost_available (20261230160000_ghost_available.sql): signed in only, 60 calls per minute
// (then rate_limited), and the boolean equals private.find_ghost_source(uid, elo) being non-empty.

let db: Db;

beforeEach(async () => {
  db = await createDb();
  await seedQuestions(db);
}, 180_000);

/** A finished ranked duel. Each player answers the first N slots (wrong for the second player). */
async function recordedDuel(aElo: number, bElo: number, aAnswers: number, bAnswers: number, names = ["alice", "bob"]) {
  const a = await makeUser(db, names[0], aElo);
  const b = await makeUser(db, names[1], bElo);
  expect(await rpc(db, a, "join_queue")).toBeNull();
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

const findSource = async (uid: string, elo: number) =>
  (
    await db.query<{ match_id: string; user_id: string; elo_before: number }>(
      `select * from private.find_ghost_source($1, $2)`,
      [uid, elo],
    )
  ).rows;

const available = (uid: string) => rpc<boolean>(db, uid, "ghost_available");

describe("ghost_available", () => {
  test("true when a recorded run fits the caller", async () => {
    await recordedDuel(900, 1100, 3, 1);
    const carl = await makeUser(db, "carl", 1450);
    expect(await available(carl)).toBe(true);
  });

  test("false when no run fits", async () => {
    const carl = await makeUser(db, "carl", 1600);
    expect(await available(carl)).toBe(false); // empty pool
  });

  test("anon is denied", async () => {
    const p = await db.query<{ ok: boolean }>(
      `select has_function_privilege('anon', 'public.ghost_available()', 'execute') as ok`,
    );
    expect(p.rows[0].ok).toBe(false);
    const err = await db
      .transaction(async (tx) => {
        await tx.exec(`set local role anon`);
        await tx.query(`select public.ghost_available()`);
        return null;
      })
      .catch((e: Error) => e.message);
    expect(err).toMatch(/permission denied/);
  });

  test("the 61st call in a minute is rate_limited", async () => {
    const carl = await makeUser(db, "carl", 1450);
    const out = await db.transaction(async (tx) => {
      await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [carl]);
      await tx.exec(`set local role authenticated`);
      const res: (string | null)[] = [];
      for (let i = 0; i < 61; i++) {
        await tx.exec("savepoint call");
        try {
          await tx.query(`select public.ghost_available()`);
          await tx.exec("release savepoint call");
          res.push(null);
        } catch (e) {
          await tx.exec("rollback to savepoint call");
          res.push((e as Error).message);
        }
      }
      return res;
    });
    expect(out.slice(0, 60)).toEqual(Array(60).fill(null));
    expect(String(out[60])).toMatch(/rate_limited/);
  });

  test("matches find_ghost_source for several callers, including one who has seen the questions", async () => {
    const { mid } = await recordedDuel(900, 1100, 3, 1);
    const cases: [string, number][] = [
      ["carl", 1450],
      ["dana", 1000],
      ["erin", 1600],
      ["fred", 500],
    ];
    for (const [name, elo] of cases) {
      const u = await makeUser(db, name, elo);
      expect(await available(u), name).toBe((await findSource(u, elo)).length > 0);
    }
    const gina = await makeUser(db, "gina", 1000);
    await db.query(
      `insert into seen_questions (user_id, question_id)
       select $1, question_id from match_questions where match_id = $2 on conflict do nothing`,
      [gina, mid],
    );
    expect(await findSource(gina, 1000)).toHaveLength(0);
    expect(await available(gina)).toBe(false);
  });
});
