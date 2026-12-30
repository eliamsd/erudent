import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, test } from "vitest";
import { answerKeysIn, asUser, createDb, makeUser, seedQuestions, type Db } from "./harness";

// Guest matches: service_role-only RPCs guest_start / guest_answer / guest_finish over the active math practice
// pool. 10 guest_start per ip_hash per hour (rate_limited after that). No ranked writes.

let db: Db;

beforeEach(async () => {
  db = await createDb();
  await seedQuestions(db, 5, "ranked");
  await seedQuestions(db, 1, "practice");
}, 180_000);

type Start = { match_id: string; questions: { idx: number; prompt: string; choices: unknown }[] };
type Answer = { status: string; correct?: boolean; answer?: string };
type Finish = { score: number; total_ms: number; compared_to: number; beat_pct: number | null };

async function service<T>(fn: string, args: unknown[]): Promise<T> {
  const ph = args.map((_, i) => `$${i + 1}`).join(", ");
  const rows = await db.transaction(async (tx) => {
    await tx.exec("set local role service_role");
    return (await tx.query<{ v: T }>(`select public.${fn}(${ph}) as v`, args)).rows;
  });
  return rows[0].v;
}
const guestStart = (ip: string, s: string) => service<Start>("guest_start", [ip, s]);
const guestAnswer = (m: string, s: string, idx: number, a: string) => service<Answer>("guest_answer", [m, s, idx, a]);
const guestFinish = (m: string, s: string) => service<Finish>("guest_finish", [m, s]);

async function keyAt(m: string, idx: number) {
  const r = await db.query<{ answer: string }>(
    `select q.answer from guest_matches g join questions q on q.id = g.question_ids[$2::int + 1] where g.id = $1`,
    [m, idx],
  );
  return r.rows[0].answer;
}
const count = async (table: string) => (await db.query<{ n: number }>(`select count(*)::int as n from ${table}`)).rows[0].n;

describe("guest match", () => {
  test("full match: start, answer all three, finish", async () => {
    const { match_id, questions } = await guestStart("ip", "s");
    expect(questions.map((q) => q.idx)).toEqual([0, 1, 2]);
    const r0 = await guestAnswer(match_id, "s", 0, await keyAt(match_id, 0));
    expect(r0).toMatchObject({ status: "ok", correct: true });
    const r1 = await guestAnswer(match_id, "s", 1, "0");
    expect(r1.correct).toBe(false);
    await guestAnswer(match_id, "s", 2, await keyAt(match_id, 2));
    const f = await guestFinish(match_id, "s");
    expect(f).toMatchObject({ score: 2, compared_to: 0, beat_pct: null });
    expect(await count("guest_recorded_runs")).toBe(1);
  });

  test("no answers are revealed before answering", async () => {
    const r = await guestStart("ip", "s");
    expect(answerKeysIn(r)).toEqual([]);
    expect(JSON.stringify(r)).not.toContain('"correct"');
    const bad = await guestAnswer(r.match_id, "s", 0, "abc");
    expect(bad.status).toBe("invalid_format");
    expect(answerKeysIn(bad)).toEqual([]);
  });

  test("rate limit: 10 ok, 11th rate_limited, window expires", async () => {
    for (let i = 0; i < 10; i++) await guestStart("ip", `s${i}`);
    await expect(guestStart("ip", "s10")).rejects.toThrow(/rate_limited/);
    expect(await count("guest_matches")).toBe(10);
    await db.query(`update guest_rate_hits set created_at = created_at - interval '61 minutes'`);
    expect((await guestStart("ip", "s11")).match_id).toBeTruthy();
  });

  test("ranked bank is never used", async () => {
    const used = new Set<string>();
    for (let i = 0; i < 6; i++) {
      const { match_id } = await guestStart("ip", `s${i}`);
      const r = await db.query<{ question_ids: string[] }>(`select question_ids from guest_matches where id = $1`, [match_id]);
      r.rows[0].question_ids.forEach((id) => used.add(id));
    }
    const ranked = await db.query(`select 1 from questions where id = any($1::uuid[]) and pool <> 'practice'`, [[...used]]);
    expect(ranked.rows).toEqual([]);
  });

  test("fewer than 3 eligible questions: no_questions", async () => {
    await db.query(`update questions set active = false where pool = 'practice' and tier > 2`);
    await expect(guestStart("ip", "s")).rejects.toThrow(/no_questions/);
    expect(await count("guest_matches")).toBe(0);
    expect(await count("guest_rate_hits")).toBe(0);
  });

  test("no Elo, profile or match writes", async () => {
    await makeUser(db, "alice", 1234, 7);
    const snap = async () => ({
      profiles: (await db.query(`select * from profiles order by id`)).rows,
      matches: await count("matches"),
      match_players: await count("match_players"),
      submissions: await count("submissions"),
      practice_attempts: await count("practice_attempts"),
      seen_questions: await count("seen_questions"),
    });
    const before = await snap();
    const { match_id } = await guestStart("ip", "s");
    for (let i = 0; i < 3; i++) await guestAnswer(match_id, "s", i, await keyAt(match_id, i));
    await guestFinish(match_id, "s");
    expect(await snap()).toEqual(before);
  });

  test("anon and authenticated get permission denied on all three functions", async () => {
    const id = randomUUID();
    for (const uid of [null, randomUUID()]) {
      await expect(asUser(db, uid, `select public.guest_start($1, $2)`, ["ip", "s"])).rejects.toThrow(/permission denied/);
      await expect(asUser(db, uid, `select public.guest_answer($1::uuid, $2, $3::int, $4)`, [id, "s", 0, "1"])).rejects.toThrow(/permission denied/);
      await expect(asUser(db, uid, `select public.guest_finish($1::uuid, $2)`, [id, "s"])).rejects.toThrow(/permission denied/);
    }
  });
});
