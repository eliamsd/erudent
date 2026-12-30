import { existsSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import * as masteryLib from "@/lib/mastery";
import { asUser, createDb, makeUser, rpc, seedQuestions, type Db } from "../db/harness";

// Practice per discipline: next_practice_question takes an optional discipline (math by default),
// serves only that discipline, refuses disabled/unknown ones before writing anything, and keeps
// progress (level, tier, streak, stats, mastery) separate per discipline.

const MIGRATION = "20261220130000_practice_discipline.sql";

type Served = { question_id: string; tier: number; auto: boolean; selected_tier: number; progress: number | null };
type Result = { status: string; correct?: boolean; streak?: number; tier?: number };
type Stats = {
  attempted: number;
  correct: number;
  streak: number;
  best_streak: number;
  auto: boolean;
  tier: number | null;
};

let db: Db;

beforeEach(async () => {
  db = await createDb();
  await seedQuestions(db, 5, "practice");
}, 180_000);

async function addMedicine(tiers = [1, 2, 3, 4, 5, 6], perTier = 5) {
  for (const t of tiers) {
    for (let i = 1; i <= perTier; i++) {
      await db.query(
        `insert into questions (tier, topic, prompt, answer, solution, pool, discipline)
         values ($1, 'Cardiology', $2, $3, 'because', 'practice', 'medicine')`,
        [t, `Medicine practice tier ${t} #${i}`, String(9000 + t * 100 + i)],
      );
    }
  }
}
const enableMedicine = () => db.query(`update disciplines set active = true where id = 'medicine'`);

const nextIn = (uid: string, d: string | null, tier: number | null = null) =>
  rpc<Served>(db, uid, "next_practice_question", [tier, null, null, d]);
const nextMath = (uid: string, tier: number | null = null) => rpc<Served>(db, uid, "next_practice_question", [tier, null, null]);
const submitIn = (uid: string, answer: string, d: string) => rpc<Result>(db, uid, "submit_practice_answer", [answer, d]);
const submitMath = (uid: string, answer: string) => rpc<Result>(db, uid, "submit_practice_answer", [answer]);
const skipIn = (uid: string, d: string) => rpc<Result>(db, uid, "skip_practice_question", [d]);
const skipMath = (uid: string) => rpc<Result>(db, uid, "skip_practice_question");
const statsIn = (uid: string, d: string) => rpc<Stats>(db, uid, "practice_stats", [d]);
const statsMath = (uid: string) => rpc<Stats>(db, uid, "practice_stats");

const disciplineOf = async (id: string) =>
  (await db.query<{ discipline: string }>(`select discipline from questions where id = $1`, [id])).rows[0].discipline;

/** Answer of the question currently served to uid in discipline d (admin view). */
async function servedAnswer(uid: string, d: string) {
  const r = await db.query<{ answer: string }>(
    `select q.answer from practice_state s join questions q on q.id = s.current_question_id
      where s.user_id = $1 and q.discipline = $2`,
    [uid, d],
  );
  return r.rows[0].answer;
}

const wrong = (a: string) => String(Number(a) + 1);

describe("migration", () => {
  test("ships as one new migration file", () => {
    expect(existsSync(join(__dirname, "../../supabase/migrations", MIGRATION))).toBe(true);
  });
});

describe("math stays the default", () => {
  test("0- and 3-arg calls serve math and share state with an explicit 'math'", async () => {
    await enableMedicine();
    await addMedicine();
    const uid = await makeUser(db, "alice");
    const a = await nextMath(uid, 2);
    expect(await disciplineOf(a.question_id)).toBe("math");
    const b = await nextIn(uid, "math", 2);
    expect(b.question_id).toBe(a.question_id); // same math state row
    const r = await submitMath(uid, await servedAnswer(uid, "math"));
    expect(r).toMatchObject({ status: "ok", correct: true, streak: 1 });
    for (let i = 0; i < 6; i++) {
      const q = await nextMath(uid);
      expect(await disciplineOf(q.question_id)).toBe("math");
      await skipMath(uid);
    }
    expect(await statsMath(uid)).toMatchObject({ attempted: 7, correct: 1 });
    expect(await statsIn(uid, "math")).toMatchObject({ attempted: 7, correct: 1 });
  }, 180_000);
});

describe("medicine requests", () => {
  test("serve only medicine, fixed tier and auto", async () => {
    await enableMedicine();
    await addMedicine();
    const uid = await makeUser(db, "solo");
    for (let i = 0; i < 8; i++) {
      const q = await nextIn(uid, "medicine", 3);
      expect(await disciplineOf(q.question_id)).toBe("medicine");
      expect(q.tier).toBe(3);
      await skipIn(uid, "medicine");
    }
    for (let i = 0; i < 4; i++) {
      const q = await nextIn(uid, "medicine");
      expect(await disciplineOf(q.question_id)).toBe("medicine");
      await skipIn(uid, "medicine");
    }
  }, 180_000);

  test("a medicine tier with no medicine questions has nothing to serve, even with math there", async () => {
    await enableMedicine();
    await addMedicine([1, 3, 4, 5, 6]);
    const uid = await makeUser(db, "solo");
    await expect(nextIn(uid, "medicine", 2)).rejects.toThrow("no_questions_for_tier 2");
  }, 180_000);
});

describe("disabled or unknown disciplines are refused before any write", () => {
  test("a new player gets distinct errors and no state rows", async () => {
    await addMedicine(); // medicine stays inactive
    const uid = await makeUser(db, "newbie");
    await expect(nextIn(uid, "medicine")).rejects.toThrow("discipline_disabled");
    await expect(nextIn(uid, "code")).rejects.toThrow("discipline_disabled");
    await expect(nextIn(uid, "law")).rejects.toThrow("invalid_discipline");
    await expect(nextIn(uid, "")).rejects.toThrow("invalid_discipline");
    await expect(nextIn(uid, null)).rejects.toThrow("invalid_discipline");
    const s = await db.query<{ n: number }>(`select count(*)::int as n from practice_state where user_id = $1`, [uid]);
    expect(s.rows[0].n).toBe(0);
    const a = await db.query<{ n: number }>(`select count(*)::int as n from practice_attempts where user_id = $1`, [uid]);
    expect(a.rows[0].n).toBe(0);
  }, 180_000);

  test("submit/skip in a disabled discipline don't touch the math question or stats", async () => {
    await addMedicine();
    const uid = await makeUser(db, "mathfan");
    const q = await nextMath(uid, 2);
    await expect(submitIn(uid, "1", "medicine")).rejects.toThrow("discipline_disabled");
    await expect(skipIn(uid, "medicine")).rejects.toThrow("discipline_disabled");
    expect((await nextMath(uid, 2)).question_id).toBe(q.question_id);
    expect(await statsMath(uid)).toMatchObject({ attempted: 0, streak: 0 });
    const s = await db.query<{ n: number }>(`select count(*)::int as n from practice_state where user_id = $1`, [uid]);
    expect(s.rows[0].n).toBe(1);
  }, 180_000);

  test("disabling medicine after play refuses further medicine practice", async () => {
    await enableMedicine();
    await addMedicine();
    const uid = await makeUser(db, "switcher");
    await nextIn(uid, "medicine", 1);
    await db.query(`update disciplines set active = false where id = 'medicine'`);
    await expect(nextIn(uid, "medicine", 1)).rejects.toThrow("discipline_disabled");
    await expect(submitIn(uid, "9101", "medicine")).rejects.toThrow("discipline_disabled");
    const a = await db.query<{ n: number }>(`select count(*)::int as n from practice_attempts where user_id = $1`, [uid]);
    expect(a.rows[0].n).toBe(0);
  }, 180_000);
});

describe("progress is per discipline", () => {
  test("medicine streaks and tier moves don't change math, and the reverse", async () => {
    await enableMedicine();
    await addMedicine();
    const uid = await makeUser(db, "both", 900); // Elo tier 3

    for (let i = 0; i < 2; i++) {
      await nextMath(uid);
      expect((await submitMath(uid, await servedAnswer(uid, "math"))).correct).toBe(true);
    }
    const mathServed = await nextMath(uid);
    const mathBefore = await statsMath(uid);
    expect(mathBefore).toMatchObject({ attempted: 2, correct: 2, streak: 2, best_streak: 2, auto: true, tier: 3 });

    // A fresh medicine state starts from the Elo tier, not from the math level.
    const first = await nextIn(uid, "medicine");
    expect(first).toMatchObject({ tier: 3, auto: true, selected_tier: 3, progress: 0.25 });
    let last: Result = { status: "" };
    for (let i = 0; i < 6; i++) {
      await nextIn(uid, "medicine");
      last = await submitIn(uid, await servedAnswer(uid, "medicine"), "medicine");
      expect(last.correct).toBe(true);
    }
    expect(last.tier).toBe(4); // 6 right in a row moves medicine up
    await nextIn(uid, "medicine");
    expect((await submitIn(uid, wrong(await servedAnswer(uid, "medicine")), "medicine")).streak).toBe(0);

    // Math untouched: same served question, same progress, same numbers.
    const mathAgain = await nextMath(uid);
    expect(mathAgain.question_id).toBe(mathServed.question_id);
    expect(mathAgain.progress).toBe(mathServed.progress);
    expect(mathAgain.tier).toBe(3);
    expect(await statsMath(uid)).toEqual(mathBefore);

    const med = await statsIn(uid, "medicine");
    expect(med).toMatchObject({ attempted: 7, correct: 6, streak: 0, best_streak: 6, auto: true, tier: 4 });

    // Reverse: math misses don't move medicine.
    await skipMath(uid);
    await nextMath(uid);
    await skipMath(uid);
    expect(await statsMath(uid)).toMatchObject({ attempted: 4, correct: 2, streak: 0, best_streak: 2 });
    expect(await statsIn(uid, "medicine")).toEqual(med);
  }, 180_000);

  test("an existing practice player keeps their progress as math after the migration", async () => {
    let legacy = "";
    let served = "";
    db = await createDb({
      [MIGRATION]: async (pg) => {
        await seedQuestions(pg, 5, "practice");
        legacy = await makeUser(pg, "legacy", 900);
        await rpc(pg, legacy, "next_practice_question", [2, null, null]);
        const a = await pg.query<{ answer: string }>(
          `select q.answer from practice_state s join questions q on q.id = s.current_question_id where s.user_id = $1`,
          [legacy],
        );
        await rpc(pg, legacy, "submit_practice_answer", [a.rows[0].answer]);
        served = (await rpc<Served>(pg, legacy, "next_practice_question", [2, null, null])).question_id;
      },
    });
    expect(legacy).not.toBe(""); // the hook ran: the migration file exists under its agreed name
    await enableMedicine();
    await addMedicine();

    expect(await statsMath(legacy)).toMatchObject({ attempted: 1, correct: 1, streak: 1, best_streak: 1, auto: false, tier: 2 });
    expect((await nextMath(legacy, 2)).question_id).toBe(served);
    expect(await statsIn(legacy, "medicine")).toMatchObject({ attempted: 0, correct: 0, streak: 0, best_streak: 0 });
    const m = await nextIn(legacy, "medicine", 2);
    expect(await disciplineOf(m.question_id)).toBe("medicine");
    expect((await nextMath(legacy, 2)).question_id).toBe(served);
  }, 180_000);
});

describe("mastery per discipline", () => {
  test("get_mastery defaults to math; medicine practice shows only under 'medicine'", async () => {
    await enableMedicine();
    await addMedicine();
    const uid = await makeUser(db, "scholar");
    await nextMath(uid, 1);
    await submitMath(uid, await servedAnswer(uid, "math"));
    await nextIn(uid, "medicine", 2);
    await submitIn(uid, await servedAnswer(uid, "medicine"), "medicine");

    expect(await asUser(db, uid, `select * from public.get_mastery()`)).toEqual([
      { topic: "Algebra", tier: 1, attempted: 1, correct: 1 },
    ]);
    expect(await asUser(db, uid, `select * from public.get_mastery($1, 'medicine')`, [uid])).toEqual([
      { topic: "Cardiology", tier: 2, attempted: 1, correct: 1 },
    ]);
  }, 180_000);

  test("mastery.ts filters rows by discipline; rows without one count as math", () => {
    const lib = masteryLib as unknown as Record<string, unknown>;
    expect(typeof lib.rowsForDiscipline).toBe("function");
    const f = lib.rowsForDiscipline as (rows: unknown[], d: string) => unknown[];
    const rows = [
      { topic: "Algebra", tier: 1, attempted: 2, correct: 1 },
      { topic: "Cardiology", tier: 2, attempted: 1, correct: 1, discipline: "medicine" },
      { topic: "Geometry", tier: 3, attempted: 1, correct: 0, discipline: "math" },
    ];
    expect(f(rows, "math")).toEqual([rows[0], rows[2]]);
    expect(f(rows, "medicine")).toEqual([rows[1]]);
    expect(masteryLib.TOPICS[0]).toBe("Algebra");
  });
});
